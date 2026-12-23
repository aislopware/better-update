import { Effect } from "effect";

import {
  patchR2Key,
  selectPatchCandidates,
  validateAssetRuntime,
} from "../protocol/patch-negotiation";
import { BundleRepo, ManifestRepo } from "../repositories";

import type { PatchFallback, PatchRequest } from "../protocol/patch-negotiation";
import type { StoredBlob } from "../repositories/bundle";

// Multi-repo orchestration for the Expo OTA bundle route (A-IM negotiation).
//
// Decides patch-vs-full for a requested update id, composing the pure protocol/
// selection logic (candidate base ids, deterministic patch R2 key, runtime
// validation) with the ManifestRepo (resolve the launch asset + its runtime
// version) and BundleRepo (R2 reads). No HTTP, no cloudflare/ — the handler
// turns the returned decision into a Response.

/** The requested update id is unknown, or its runtime version does not match. */
export interface BundleResolutionNotFound {
  readonly kind: "not-found";
}

/** Serve a precomputed bsdiff patch computed against `baseUpdateId`. */
export interface BundleResolutionPatch {
  readonly kind: "patch";
  readonly baseUpdateId: string;
  readonly blob: StoredBlob;
}

/**
 * Why a full bundle went out instead of a patch:
 *   - `not-attempted`: the client did not offer bsdiff, or offered no usable
 *     base (no current update, no platform, or it already runs the target).
 *   - `missing`: no precomputed patch exists for the device's base (yet —
 *     the CLI uploads patches after the update row lands).
 *   - `failed`: the patch read errored or ran out of its time budget.
 */
export type { PatchFallback } from "../protocol/patch-negotiation";

/** Serve the full launch bundle (backward-compatible fallback). */
export interface BundleResolutionFull {
  readonly kind: "full";
  readonly blob: StoredBlob;
  readonly patchFallback: PatchFallback;
}

export type BundleResolution =
  | BundleResolutionNotFound
  | BundleResolutionPatch
  | BundleResolutionFull;

const notFound: BundleResolution = { kind: "not-found" };

const NOT_ATTEMPTED: PatchFallback = "not-attempted";
const MISSING: PatchFallback = "missing";
const FAILED: PatchFallback = "failed";

interface FoundPatch {
  readonly baseUpdateId: string;
  readonly blob: StoredBlob;
}

/**
 * Probe the patch base candidate ([current] only — SDK-56 rejects any base that
 * is not the device's currently-launched update) and return the precomputed
 * patch present in R2, or why none can be served. A failed read is not an
 * error here: the full bundle is always behind a patch, so it degrades to that.
 */
const resolvePatch = (params: {
  readonly request: PatchRequest;
  readonly projectId: string;
  readonly runtimeVersion: string;
  readonly platform: string;
  readonly updateId: string;
}) =>
  Effect.gen(function* () {
    const bundleRepo = yield* BundleRepo;
    const candidates = selectPatchCandidates(params.request, params.updateId);
    if (candidates.length === 0) {
      return NOT_ATTEMPTED;
    }

    // Probe candidates in order; first hit wins, short-circuiting the rest.
    return yield* Effect.reduce(
      candidates,
      (): FoundPatch | null => null,
      (found, baseUpdateId) =>
        found === null
          ? bundleRepo
              .getPatch({
                key: patchR2Key({
                  projectId: params.projectId,
                  runtimeVersion: params.runtimeVersion,
                  platform: params.platform,
                  fromUpdateId: baseUpdateId,
                  toUpdateId: params.updateId,
                }),
              })
              .pipe(Effect.map((blob) => (blob === null ? null : { baseUpdateId, blob })))
          : Effect.succeed(found),
    ).pipe(
      Effect.map((found): FoundPatch | PatchFallback => found ?? MISSING),
      Effect.catchTag("R2ReadError", (error) =>
        Effect.logWarning("Patch read failed; serving the full bundle", {
          projectId: params.projectId,
          updateId: params.updateId,
          cause: String(error.cause),
        }).pipe(Effect.as(FAILED)),
      ),
    );
  });

/**
 * Resolve what to serve for a bundle request: a bsdiff patch when the client
 * supports it and a matching precomputed patch can be read, otherwise the full
 * launch bundle. Returns not-found when the update id is unknown in that project or the
 * request's runtime version does not match the update's runtime version.
 */
export const resolveBundle = (params: {
  readonly request: PatchRequest;
  readonly projectId: string;
  readonly updateId: string;
}) =>
  Effect.gen(function* () {
    const manifestRepo = yield* ManifestRepo;
    const bundleRepo = yield* BundleRepo;

    const launchAsset = yield* manifestRepo.findLaunchAssetForUpdate({
      projectId: params.projectId,
      updateId: params.updateId,
    });
    if (launchAsset === null) {
      return notFound;
    }

    if (
      !validateAssetRuntime({
        headerRuntimeVersion: params.request.runtimeVersion,
        updateRuntimeVersion: launchAsset.runtime_version,
      })
    ) {
      return notFound;
    }

    const patch =
      params.request.supportsBsdiff && params.request.platform !== undefined
        ? yield* resolvePatch({
            request: params.request,
            projectId: params.projectId,
            runtimeVersion: launchAsset.runtime_version,
            platform: params.request.platform,
            updateId: params.updateId,
          })
        : NOT_ATTEMPTED;
    if (typeof patch === "object") {
      return {
        kind: "patch",
        baseUpdateId: patch.baseUpdateId,
        blob: patch.blob,
      } satisfies BundleResolutionPatch;
    }

    const blob = yield* bundleRepo.getFullBundle({ hash: launchAsset.hash });
    if (blob === null) {
      return notFound;
    }
    return { kind: "full", blob, patchFallback: patch } satisfies BundleResolutionFull;
  });
