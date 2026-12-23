import { Context, Effect, Layer } from "effect";

import { toDbNull } from "../lib/nullable";
import { toChecksumSha256Base64 } from "../lib/r2-helpers";
import { cloudflareEnv } from "./context";
import { r2Checksums } from "./r2-accessors";
import { r2DeleteKeys, r2Operation } from "./r2-live";
import { generateUploadUrl } from "./signed-url";

export interface StoredBlob {
  readonly body: ReadableStream | null;
  readonly size: number;
  readonly etag: string | null;
  readonly contentType: string | null;
  readonly uploaded: Date | null;
  readonly checksumSha256Base64: string | null;
}

export interface StoredBlobMetadata {
  readonly size: number;
  readonly etag: string | null;
  readonly contentType: string | null;
  readonly uploaded: Date | null;
  readonly checksumSha256Base64: string | null;
}

export interface AssetStorageService {
  readonly createUploadUrl: (params: {
    readonly key: string;
    readonly contentType: string;
    readonly checksumSha256Base64?: string;
    readonly cacheControl?: string;
    readonly expiresIn: number;
  }) => Effect.Effect<string>;
  readonly headObject: (params: {
    readonly key: string;
  }) => Effect.Effect<StoredBlobMetadata | null>;
  readonly deleteObjects: (params: { readonly keys: readonly string[] }) => Effect.Effect<void>;
}

export class AssetStorage extends Context.Service<AssetStorage, AssetStorageService>()(
  "server/AssetStorage",
) {}

const toStoredBlobMetadata = (object: R2Object): StoredBlobMetadata => ({
  size: object.size,
  etag: object.httpEtag,
  contentType: toDbNull(object.httpMetadata?.contentType),
  uploaded: object.uploaded,
  checksumSha256Base64: toChecksumSha256Base64(r2Checksums(object)),
});

export const AssetStorageLive = Layer.succeed(AssetStorage, {
  createUploadUrl: (params) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      return yield* Effect.promise(async () =>
        generateUploadUrl(env, {
          bucketName: env.ASSETS_BUCKET_NAME ?? "better-update-assets",
          key: params.key,
          contentType: params.contentType,
          expiresIn: params.expiresIn,
          ...(params.checksumSha256Base64
            ? { checksumSha256Base64: params.checksumSha256Base64 }
            : {}),
          ...(params.cacheControl ? { cacheControl: params.cacheControl } : {}),
        }),
      );
    }),

  headObject: (params) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      const object = yield* r2Operation(async () => env.ASSETS_BUCKET.head(params.key));
      return object ? toStoredBlobMetadata(object) : null;
    }),

  deleteObjects: (params) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      yield* r2DeleteKeys(env.ASSETS_BUCKET, params.keys);
    }),
});
