import { Effect, Schema } from "effect";

import type { CompleteSourcemapBody, ReserveSourcemapBody } from "@better-update/api";

import { logAudit } from "../audit/logger";
import { assertBranchWriteAccess } from "../auth/branch-access";
import { CurrentActor } from "../auth/current-actor";
import { assertProjectOwnership } from "../auth/ownership";
import { assertAccess } from "../auth/policy";
import { BuildRuntime } from "../cloudflare/build-runtime";
import { createDirectUploadHeaders } from "../cloudflare/signed-url";
import { BadRequest, NotFound } from "../errors";
import { toApiBadRequestReadEffect } from "../http/to-api-effect";
import { BranchRepo, DebugArtifactRepo, UpdateRepo } from "../repositories";
import {
  completedUpload,
  completionMatchesReservation,
  DOWNLOAD_EXPIRY_SECONDS,
  downloadExpiresAtIso,
  KV_RESERVATION_TTL,
  parseReservation,
  sha256HexToBase64,
  UPLOAD_EXPIRY_SECONDS,
  uploadExpiresAtIso,
} from "./upload-reservation";

import type { UpdateSourcemapModel } from "../debug-artifact-models";

const SOURCEMAP_CONTENT_TYPE = "application/json";

/**
 * Sourcemaps live in the PRIVATE builds bucket (never the public assets CDN —
 * a sourcemap reconstructs the original source) under a deterministic
 * per-update key, so re-publishing a sourcemap overwrites in place.
 */
export const updateSourcemapKey = (params: {
  readonly organizationId: string;
  readonly projectId: string;
  readonly updateId: string;
}) => `sourcemaps/${params.organizationId}/${params.projectId}/${params.updateId}.map`;

const sourcemapReservationId = (updateId: string) => `sourcemap:${updateId}`;

const SourcemapReservationSchema = Schema.Struct({
  r2Key: Schema.String,
  sha256: Schema.String,
  byteSize: Schema.Number,
});

const toApiSourcemap = (model: UpdateSourcemapModel) => ({
  updateId: model.updateId,
  byteSize: model.byteSize,
  sha256: model.sha256,
  createdAt: model.createdAt,
});

/**
 * Resolve update → branch → project and gate the caller. `create` takes what
 * publishing to the branch takes, the protected channels it serves included;
 * `read` mirrors the other update read endpoints.
 */
const assertUpdateAccess = (updateId: string, action: "create" | "read") =>
  Effect.gen(function* () {
    const updateRepo = yield* UpdateRepo;
    const update = yield* updateRepo.findById({ id: updateId });
    const branchRepo = yield* BranchRepo;
    const branch = yield* branchRepo.findById({ id: update.branchId });
    yield* assertProjectOwnership(branch.projectId, "Update");
    yield* action === "create"
      ? assertBranchWriteAccess("update", action, branch)
      : assertAccess("update", action, {
          kind: "environment",
          projectId: branch.projectId,
          environment: branch.name,
        });
    return { update, projectId: branch.projectId };
  });

export const handleReserveSourcemap = ({
  params,
  payload,
}: {
  readonly params: { readonly id: string };
  readonly payload: typeof ReserveSourcemapBody.Type;
}) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      const { projectId } = yield* assertUpdateAccess(params.id, "create");
      const ctx = yield* CurrentActor;
      const runtime = yield* BuildRuntime;

      const r2Key = updateSourcemapKey({
        organizationId: ctx.organizationId,
        projectId,
        updateId: params.id,
      });
      const checksumSha256Base64 = yield* sha256HexToBase64(payload.sha256, "Sourcemap");
      const uploadUrl = yield* runtime.createUploadUrl({
        key: r2Key,
        expiresIn: UPLOAD_EXPIRY_SECONDS,
        contentType: SOURCEMAP_CONTENT_TYPE,
        checksumSha256Base64,
      });

      yield* runtime.putReservation({
        id: sourcemapReservationId(params.id),
        value: JSON.stringify({
          r2Key,
          sha256: payload.sha256.toLowerCase(),
          byteSize: payload.byteSize,
        }),
        ttlSeconds: KV_RESERVATION_TTL,
      });

      return {
        uploadUrl,
        uploadExpiresAt: uploadExpiresAtIso(),
        uploadHeaders: createDirectUploadHeaders({
          checksumSha256Base64,
          contentType: SOURCEMAP_CONTENT_TYPE,
        }),
      };
    }),
  );

export const handleCompleteSourcemap = ({
  params,
  payload,
}: {
  readonly params: { readonly id: string };
  readonly payload: typeof CompleteSourcemapBody.Type;
}) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      const { projectId } = yield* assertUpdateAccess(params.id, "create");
      const runtime = yield* BuildRuntime;

      const reservationId = sourcemapReservationId(params.id);
      const reservationJson = yield* runtime.getReservation({ id: reservationId });
      if (!reservationJson) {
        const stored = yield* DebugArtifactRepo.use((repo) =>
          repo.findSourcemapByUpdateId({ updateId: params.id }),
        );
        return toApiSourcemap(yield* completedUpload(payload, stored, "Sourcemap reservation"));
      }
      const reservation = yield* parseReservation(
        reservationJson,
        SourcemapReservationSchema,
        "Sourcemap reservation",
      );

      if (!completionMatchesReservation(payload, reservation)) {
        return yield* new BadRequest({
          message: "Sourcemap completion payload does not match the reservation",
        });
      }

      const repo = yield* DebugArtifactRepo;
      const sourcemap = yield* repo.upsertUpdateSourcemap({
        updateId: params.id,
        r2Key: reservation.r2Key,
        byteSize: reservation.byteSize,
        sha256: reservation.sha256,
      });

      yield* logAudit({
        action: "update.sourcemap.upload",
        resourceType: "update",
        resourceId: params.id,
        projectId,
      });

      // Last: without the reservation a repeated completion skips the steps above.
      yield* runtime.deleteReservation({ id: reservationId });

      return toApiSourcemap(sourcemap);
    }),
  );

export const handleGetSourcemap = ({ params }: { readonly params: { readonly id: string } }) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      yield* assertUpdateAccess(params.id, "read");
      const repo = yield* DebugArtifactRepo;
      const sourcemap = yield* repo.findSourcemapByUpdateId({ updateId: params.id });
      return sourcemap ? toApiSourcemap(sourcemap) : null;
    }),
  );

export const handleGetSourcemapDownload = ({
  params,
}: {
  readonly params: { readonly id: string };
}) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      yield* assertUpdateAccess(params.id, "read");
      const repo = yield* DebugArtifactRepo;
      const sourcemap = yield* repo.findSourcemapByUpdateId({ updateId: params.id });
      if (!sourcemap) {
        return yield* new NotFound({ message: `Update ${params.id} has no sourcemap` });
      }
      const runtime = yield* BuildRuntime;
      const url = yield* runtime.createDownloadUrl({
        key: sourcemap.r2Key,
        expiresIn: DOWNLOAD_EXPIRY_SECONDS,
        // Force a save dialog: a bare presigned URL would render the JSON map
        // as text when opened in a browser tab.
        contentDisposition: `attachment; filename="${params.id}.map"`,
      });
      return { url, expiresAt: downloadExpiresAtIso() };
    }),
  );
