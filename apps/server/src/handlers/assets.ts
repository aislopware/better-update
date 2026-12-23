import { fromBase64, fromBase64Url, toBase64, toBase64Url } from "@better-update/encoding";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { uniq } from "es-toolkit";

import { ManagementApi } from "../api";
import { assertProjectOwnership } from "../auth/ownership";
import { assertAccess, assertAccessAny } from "../auth/policy";
import { AssetStorage } from "../cloudflare/asset-storage";
import { createDirectUploadHeaders } from "../cloudflare/signed-url";
import { matchesAssetHash } from "../domain/asset-hash";
import { BadRequest, NotFound } from "../errors";
import { toApiBadRequestReadEffect } from "../http/to-api-effect";
import { toApiPatchUploadResult } from "../http/to-api-patch";
import { isValidPatchKey, patchR2Key } from "../protocol/patch-negotiation";
import { AssetRepo } from "../repositories/assets";

import type { AssetModel } from "../models";

const UPLOAD_EXPIRY_SECONDS = 7200;

const ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** How many affected updates a repair names: enough to act on, within one log line. */
const REPAIR_LOGGED_UPDATES = 100;

const PATCH_CONTENT_TYPE = "application/octet-stream";

const fail = (message: string) => new BadRequest({ message });

const assetR2Key = (params: { readonly hash: string }) => `assets/${params.hash}`;

const sha256Base64ToBase64Url = (hash: string) =>
  Effect.try({
    try: () => toBase64Url(fromBase64(hash)),
    catch: () => fail("Invalid base64 SHA-256 checksum"),
  });

interface RequestedAsset {
  readonly hash: string;
  readonly contentType: string;
  readonly fileExt: string;
  readonly contentChecksum?: string | undefined;
}

/**
 * Refuse a request unless every hash is derived from the content it declares.
 * The hash covers the content type, so this also refuses one hash sent with two
 * content types. It does not cover `fileExt`: two publishers may use different
 * extensions for the same bytes, and the first one registered is kept.
 */
const verifyRequestedAssets = (assets: readonly RequestedAsset[]) =>
  Effect.forEach(
    assets,
    (asset) =>
      Effect.gen(function* () {
        const { contentChecksum } = asset;
        if (contentChecksum === undefined) {
          return yield* fail("contentChecksum is required. Upgrade the CLI.");
        }
        const verified = { ...asset, contentChecksum };
        if (!(yield* matchesAssetHash(verified).pipe(Effect.orDie))) {
          return yield* fail(
            `Asset ${asset.hash} does not match its contentType and contentChecksum`,
          );
        }
        return verified;
      }),
    { concurrency: "unbounded" },
  );

/**
 * Overwrite the stored rows whose hash does not match their own content, and
 * return their hashes. The request passed `verifyRequestedAssets`, which proves
 * that such a row is the wrong one. Refusing instead would lock the honest
 * publisher out for good.
 */
const repairMismatchedRows = (params: {
  readonly requested: readonly (RequestedAsset & { readonly contentChecksum: string })[];
  readonly stored: readonly AssetModel[];
}) =>
  Effect.gen(function* () {
    const repo = yield* AssetRepo;
    const requestedByHash = new Map(params.requested.map((asset) => [asset.hash, asset]));
    const repaired = yield* Effect.forEach(
      params.stored,
      (row) =>
        Effect.gen(function* () {
          const asset = requestedByHash.get(row.hash);
          if (asset === undefined || (yield* matchesAssetHash(row).pipe(Effect.orDie))) {
            return [];
          }
          const updateIds = yield* repo.findUpdateIdsByHash({
            hash: row.hash,
            limit: REPAIR_LOGGED_UPDATES,
          });
          yield* Effect.logError("Stored asset did not match its hash; replaced it", {
            hash: row.hash,
            storedChecksum: row.contentChecksum,
            storedContentType: row.contentType,
            storedByteSize: row.byteSize,
            verifiedChecksum: asset.contentChecksum,
            updateIds,
          });
          yield* repo.replaceMismatched({
            hash: row.hash,
            contentType: asset.contentType,
            fileExt: asset.fileExt,
            contentChecksum: asset.contentChecksum,
            replaced: { contentType: row.contentType, contentChecksum: row.contentChecksum },
          });
          return [row.hash];
        }),
      { concurrency: 1 },
    );
    return new Set(repaired.flat());
  });

const toApiAsset = (asset: {
  readonly hash: string;
  readonly contentType: string;
  readonly fileExt: string;
  readonly byteSize: number;
  readonly r2Key: string;
  readonly createdAt: string;
}) => ({
  hash: asset.hash,
  contentType: asset.contentType,
  fileExt: asset.fileExt,
  byteSize: asset.byteSize,
  r2Key: asset.r2Key,
  createdAt: asset.createdAt,
});

const handleUpload = ({
  payload,
}: {
  readonly payload: {
    readonly projectId: string;
    readonly assets: readonly RequestedAsset[];
  };
}) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      yield* assertProjectOwnership(payload.projectId);
      yield* assertAccess("update", "create", { kind: "project", projectId: payload.projectId });
      const requestedAssets = yield* verifyRequestedAssets(payload.assets);

      const repo = yield* AssetRepo;
      const storage = yield* AssetStorage;

      const hashes = requestedAssets.map((asset) => asset.hash);
      const existingAssets = yield* repo.findByHashes({ hashes });
      const existingByHash = new Map(existingAssets.map((asset) => [asset.hash, asset]));
      const repairedHashes = yield* repairMismatchedRows({
        requested: requestedAssets,
        stored: existingAssets,
      });

      const uploadableAssets = requestedAssets.filter((asset) => {
        const existing = existingByHash.get(asset.hash);
        return existing === undefined || existing.byteSize === 0 || repairedHashes.has(asset.hash);
      });
      const newAssets = uploadableAssets.filter((asset) => !existingByHash.has(asset.hash));
      const uploadableHashes = new Set(uploadableAssets.map((asset) => asset.hash));
      const deduplicatedRequestedHashes = uniq(
        requestedAssets
          .filter((asset) => !uploadableHashes.has(asset.hash))
          .map((asset) => asset.hash),
      );

      if (newAssets.length > 0) {
        yield* repo.insertBatch({
          assets: newAssets.map((asset) => ({
            hash: asset.hash,
            contentType: asset.contentType,
            fileExt: asset.fileExt,
            byteSize: 0,
            r2Key: assetR2Key(asset),
            contentChecksum: asset.contentChecksum,
          })),
        });
      }

      const uploaded = yield* Effect.forEach(
        uploadableAssets,
        (asset) =>
          Effect.gen(function* () {
            // R2 checks the uploaded bytes against the file's own checksum, not
            // the derived hash.
            const checksumSha256Base64 = toBase64(fromBase64Url(asset.contentChecksum));
            const uploadUrl = yield* storage.createUploadUrl({
              key: assetR2Key(asset),
              contentType: asset.contentType,
              checksumSha256Base64,
              cacheControl: ASSET_CACHE_CONTROL,
              expiresIn: UPLOAD_EXPIRY_SECONDS,
            });
            const uploadExpiresAt = new Date(
              Date.now() + UPLOAD_EXPIRY_SECONDS * 1000,
            ).toISOString();

            return {
              hash: asset.hash,
              uploadMode: "single" as const,
              uploadUrl,
              uploadExpiresAt,
              uploadHeaders: createDirectUploadHeaders({
                checksumSha256Base64,
                contentType: asset.contentType,
                cacheControl: ASSET_CACHE_CONTROL,
              }),
            };
          }),
        { concurrency: "unbounded" },
      );

      return {
        uploaded,
        deduplicated: deduplicatedRequestedHashes,
      };
    }),
  );

const handlePatchUpload = ({
  payload,
}: {
  readonly payload: {
    readonly projectId: string;
    readonly runtimeVersion: string;
    readonly platform: "ios" | "android";
    readonly fromUpdateId: string;
    readonly toUpdateId: string;
  };
}) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      yield* assertProjectOwnership(payload.projectId);
      yield* assertAccess("update", "create", { kind: "project", projectId: payload.projectId });

      if (payload.fromUpdateId === payload.toUpdateId) {
        return yield* fail("A patch cannot have the same from and to update");
      }

      // Build the R2 key server-side from the request tuple — never trust a
      // client-sent key — then assert its shape before presigning.
      const keyParams = {
        projectId: payload.projectId,
        runtimeVersion: payload.runtimeVersion,
        platform: payload.platform,
        fromUpdateId: payload.fromUpdateId,
        toUpdateId: payload.toUpdateId,
      };
      const key = patchR2Key(keyParams);
      if (!isValidPatchKey(key, keyParams)) {
        return yield* fail("Invalid patch key parameters");
      }

      const storage = yield* AssetStorage;
      const uploadUrl = yield* storage.createUploadUrl({
        key,
        contentType: PATCH_CONTENT_TYPE,
        expiresIn: UPLOAD_EXPIRY_SECONDS,
      });
      const uploadExpiresAt = new Date(Date.now() + UPLOAD_EXPIRY_SECONDS * 1000).toISOString();

      return toApiPatchUploadResult({
        key,
        uploadUrl,
        uploadExpiresAt,
        uploadHeaders: createDirectUploadHeaders({ contentType: PATCH_CONTENT_TYPE }),
      });
    }),
  );

const handleFinalize = ({ params }: { readonly params: { readonly hash: string } }) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      // Assets are content-addressed (no project on the row), so finalize has no
      // ObjectRef to scope to. It is a benign precursor: the bytes were already
      // uploaded via the project-scoped `upload` presign. Gate on holding
      // `update:create` on ANY scope so narrow per-project publishers pass while
      // a no-create principal (e.g. viewer) is still rejected.
      yield* assertAccessAny("update", "create");

      const repo = yield* AssetRepo;
      const storage = yield* AssetStorage;
      const asset = yield* repo.findByHash({ hash: params.hash });

      if (!asset) {
        return yield* new NotFound({ message: "Asset not registered" });
      }

      if (asset.byteSize > 0) {
        return toApiAsset(asset);
      }

      // A row registered before uploads were verified may promise content that is
      // not what its hash names. Registering it again repairs the row.
      if (!(yield* matchesAssetHash(asset).pipe(Effect.orDie))) {
        return yield* fail("Register this asset again with a current CLI.");
      }

      const stored = yield* storage.headObject({ key: asset.r2Key });
      if (!stored) {
        return yield* new NotFound({ message: "Asset not uploaded to R2" });
      }

      if (stored.checksumSha256Base64 === null) {
        return yield* new BadRequest({
          message: `Asset ${asset.hash} is missing an R2 SHA-256 checksum`,
        });
      }

      const storedChecksum = yield* sha256Base64ToBase64Url(stored.checksumSha256Base64);
      if (storedChecksum !== asset.contentChecksum) {
        return yield* new BadRequest({
          message: `Asset ${asset.hash} checksum does not match uploaded bytes`,
        });
      }

      if (stored.contentType !== null && stored.contentType !== asset.contentType) {
        return yield* new BadRequest({
          message: `Asset ${asset.hash} content type mismatch: expected ${asset.contentType}, got ${stored.contentType}`,
        });
      }

      yield* repo.updateByteSize({ hash: asset.hash, byteSize: stored.size });

      return toApiAsset({
        ...asset,
        byteSize: stored.size,
      });
    }),
  );

export const AssetsGroupLive = HttpApiBuilder.group(ManagementApi, "assets", (handlers) =>
  handlers
    .handle("upload", handleUpload)
    .handle("patchUpload", handlePatchUpload)
    .handle("finalize", handleFinalize),
);
