import { ArtifactFormat, BuildPlatform, Distribution } from "@better-update/api";
import { Effect, Schema } from "effect";

import type { CompleteBuildBody, CreateBuildBody } from "@better-update/api";

import { logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";
import { assertProjectOwnership } from "../auth/ownership";
import { assertAccess } from "../auth/policy";
import { BuildRuntime } from "../cloudflare/build-runtime";
import { createDirectUploadHeaders } from "../cloudflare/signed-url";
import { BadRequest, NotFound } from "../errors";
import { toApiBuild } from "../http/to-api";
import { toApiBadRequestReadEffect } from "../http/to-api-effect";
import { toDbNull } from "../lib/nullable";
import { BuildRepo, ProjectRepo } from "../repositories";
import {
  completionMatchesReservation,
  KV_RESERVATION_TTL,
  parseReservation,
  sha256HexToBase64,
  UPLOAD_EXPIRY_SECONDS,
  uploadExpiresAtIso,
} from "./upload-reservation";

const FORMAT_CONTENT_TYPES: Record<string, string> = {
  ipa: "application/octet-stream",
  apk: "application/vnd.android.package-archive",
  aab: "application/x-authorware-bin",
  "tar.gz": "application/gzip",
  dmg: "application/x-apple-diskimage",
  zip: "application/zip",
  pkg: "application/vnd.apple.installer+xml",
  exe: "application/vnd.microsoft.portable-executable",
  msi: "application/x-msi",
  appimage: "application/vnd.appimage",
  deb: "application/vnd.debian.binary-package",
  rpm: "application/x-rpm",
};

const formatForContentType = (format: string) =>
  FORMAT_CONTENT_TYPES[format] ?? "application/octet-stream";

/** The R2 key's extension; an AppImage keeps the capitalisation its tools expect. */
const artifactExt = (format: string) => (format === "appimage" ? "AppImage" : format);

const ReservationSchema = Schema.Struct({
  buildId: Schema.String,
  projectId: Schema.String,
  platform: BuildPlatform,
  profile: Schema.String,
  distribution: Distribution,
  artifactFormat: ArtifactFormat,
  runtimeVersion: Schema.NullOr(Schema.String),
  appVersion: Schema.NullOr(Schema.String),
  buildNumber: Schema.NullOr(Schema.String),
  bundleId: Schema.NullOr(Schema.String),
  gitRef: Schema.NullOr(Schema.String),
  gitCommit: Schema.NullOr(Schema.String),
  gitDirty: Schema.Boolean,
  message: Schema.NullOr(Schema.String),
  metadata: Schema.Record(Schema.String, Schema.Unknown),
  fingerprintHash: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultType(Effect.succeed(null)),
  ),
  sha256: Schema.String,
  byteSize: Schema.Number,
  checksumSha256Base64: Schema.String,
  r2Key: Schema.String,
  organizationId: Schema.String,
});

const buildArtifactKey = (params: {
  organizationId: string;
  projectId: string;
  buildId: string;
  artifactFormat: string;
}) =>
  `builds/${params.organizationId}/${params.projectId}/${params.buildId}.${artifactExt(params.artifactFormat)}`;

export const handleReserveBuild = ({
  payload,
}: {
  readonly payload: typeof CreateBuildBody.Type;
}) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      yield* assertProjectOwnership(payload.projectId);
      yield* assertAccess("build", "create", { kind: "build", projectId: payload.projectId });

      const runtime = yield* BuildRuntime;
      const ctx = yield* CurrentActor;
      const buildId = crypto.randomUUID();
      const r2Key = buildArtifactKey({
        organizationId: ctx.organizationId,
        projectId: payload.projectId,
        buildId,
        artifactFormat: payload.artifactFormat,
      });
      const contentType = formatForContentType(payload.artifactFormat);
      const checksumSha256Base64 = yield* sha256HexToBase64(payload.sha256, "Build");
      const uploadUrl = yield* runtime.createUploadUrl({
        key: r2Key,
        expiresIn: UPLOAD_EXPIRY_SECONDS,
        contentType,
        checksumSha256Base64,
      });

      const uploadExpiresAt = uploadExpiresAtIso();
      const uploadHeaders = createDirectUploadHeaders({
        checksumSha256Base64,
        contentType,
      });

      const reservation = {
        buildId,
        projectId: payload.projectId,
        platform: payload.platform,
        profile: payload.profile ?? "production",
        distribution: payload.distribution,
        artifactFormat: payload.artifactFormat,
        runtimeVersion: toDbNull(payload.runtimeVersion),
        appVersion: toDbNull(payload.appVersion),
        buildNumber: toDbNull(payload.buildNumber),
        bundleId: toDbNull(payload.bundleId),
        gitRef: toDbNull(payload.gitRef),
        gitCommit: toDbNull(payload.gitCommit),
        gitDirty: payload.gitDirty ?? false,
        message: toDbNull(payload.message),
        metadata: payload.metadata ?? {},
        fingerprintHash: toDbNull(payload.fingerprintHash),
        sha256: payload.sha256.toLowerCase(),
        byteSize: payload.byteSize,
        checksumSha256Base64,
        r2Key,
        organizationId: ctx.organizationId,
      };

      yield* runtime.putReservation({
        id: buildId,
        value: JSON.stringify(reservation),
        ttlSeconds: KV_RESERVATION_TTL,
      });

      yield* logAudit({
        action: "build.reserve",
        resourceType: "build",
        resourceId: buildId,
        projectId: payload.projectId,
        metadata: { platform: payload.platform, projectId: payload.projectId },
      });

      return {
        id: buildId,
        uploadMode: "single" as const,
        uploadUrl,
        uploadExpiresAt,
        uploadHeaders,
      };
    }),
  );

const COMPLETION_MISMATCH =
  "Build completion payload does not match the reserved artifact metadata";

// Also for a build of another organization, so its id cannot be probed.
const reservationNotFound = () =>
  new NotFound({ message: "Build reservation not found or expired" });

/**
 * A completion whose reservation is gone: a client that lost the first response
 * sends it again. The stored build answers when the payload is the same one.
 */
const findCompletedBuild = (params: {
  readonly id: string;
  readonly payload: typeof CompleteBuildBody.Type;
}) =>
  Effect.gen(function* () {
    const repo = yield* BuildRepo;
    const build = yield* repo.findById({ id: params.id }).pipe(
      Effect.tap((found) => assertProjectOwnership(found.projectId)),
      Effect.mapError(reservationNotFound),
    );
    yield* assertAccess("build", "create", {
      kind: "build",
      projectId: build.projectId,
      buildId: params.id,
    });
    if (build.artifact === null || !completionMatchesReservation(params.payload, build.artifact)) {
      return yield* new BadRequest({ message: COMPLETION_MISMATCH });
    }
    return build;
  });

export const handleCompleteBuild = ({
  params,
  payload,
}: {
  readonly params: { readonly id: string };
  readonly payload: typeof CompleteBuildBody.Type;
}) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      const runtime = yield* BuildRuntime;

      const reservationJson = yield* runtime.getReservation({ id: params.id });
      if (!reservationJson) {
        return toApiBuild(yield* findCompletedBuild({ id: params.id, payload }));
      }

      const reservation = yield* parseReservation(
        reservationJson,
        ReservationSchema,
        "Build reservation payload",
      );

      yield* assertProjectOwnership(reservation.projectId).pipe(
        Effect.mapError(reservationNotFound),
      );
      yield* assertAccess("build", "create", {
        kind: "build",
        projectId: reservation.projectId,
        buildId: params.id,
      });

      if (!completionMatchesReservation(payload, reservation)) {
        return yield* new BadRequest({ message: COMPLETION_MISMATCH });
      }

      // Skip server-side R2 head/sha verification: R2 enforces the
      // x-amz-checksum-sha256 header bound into the presigned PUT URL at
      // upload time, so a successful upload already proves the bytes match
      // the reservation's claimed sha. CLI uploads directly to the final
      // key — no staging copy needed.
      //
      // A failure from here on keeps both the object and the reservation: the
      // insert returns a build that is already stored, so the client can send
      // the completion again until every step is done.
      const [repo, projectRepo] = yield* Effect.all([BuildRepo, ProjectRepo]);
      const build = yield* repo.insert({
        id: params.id,
        projectId: reservation.projectId,
        platform: reservation.platform,
        profile: reservation.profile,
        distribution: reservation.distribution,
        runtimeVersion: reservation.runtimeVersion,
        appVersion: reservation.appVersion,
        buildNumber: reservation.buildNumber,
        bundleId: reservation.bundleId,
        gitRef: reservation.gitRef,
        gitCommit: reservation.gitCommit,
        gitDirty: reservation.gitDirty,
        message: reservation.message,
        metadataJson: JSON.stringify(reservation.metadata),
        fingerprintHash: reservation.fingerprintHash,
        artifact: {
          r2Key: reservation.r2Key,
          format: reservation.artifactFormat,
          contentType: formatForContentType(reservation.artifactFormat),
          byteSize: reservation.byteSize,
          sha256: reservation.sha256,
        },
      });

      yield* projectRepo.bumpLastActivity({
        projectId: reservation.projectId,
        at: build.createdAt,
      });

      yield* logAudit({
        action: "build.complete",
        resourceType: "build",
        resourceId: params.id,
        projectId: reservation.projectId,
      });

      // Last: without the reservation a repeated completion skips the steps above.
      yield* runtime.deleteReservation({ id: params.id });

      return toApiBuild(build);
    }),
  );
