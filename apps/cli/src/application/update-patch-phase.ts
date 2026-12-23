import path from "node:path";

import {
  launchBundleUrl,
  PATCH_BASE_FETCH_HEADER,
  PATCH_BASE_FETCH_PURPOSE,
} from "@better-update/expo-protocol";
import { FileSystem, Effect } from "effect";

import { deltaWorthIt } from "../lib/delta-worth";
import { BsdiffError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { printHuman } from "../lib/output";
import { selectBaseWindow } from "../lib/patch-base-window";
import { sha256File, sha256Namespaced } from "../lib/sha256";
import { apiClient } from "../services/api-client";
import { BsdiffService } from "../services/bsdiff";
import { ConfigStore } from "../services/config-store";
import { PatchUploader } from "../services/patch-uploader";
import { LAUNCH_CONTENT_TYPE, PresignedDownloadClient } from "../services/presigned-download";

import type { Platform } from "../lib/build-profile";
import type { AuthRequiredError } from "../lib/exit-codes";
import type { OutputMode } from "../lib/output-mode";
import type { ApiClientService } from "../services/api-client";

export interface RunPatchPhaseInput {
  readonly projectId: string;
  readonly branch: string;
  readonly runtimeVersion: string;
  readonly platform: Platform;
  /** The update just created — the patch target (bspatch newfile). */
  readonly newUpdateId: string;
  /** Launch-asset hash of that update, to skip bases that already carry its bundle. */
  readonly newLaunchAssetHash: string;
  /** Path to the new launch bundle on disk. */
  readonly newLaunchPath: string;
  /** Working directory for downloaded base bytes + produced patches. */
  readonly workDir: string;
  /** Max recent (non-embedded) bases to diff against. */
  readonly baseWindow: number;
  /** Concurrency for the per-base download+diff+upload pipeline. */
  readonly concurrency: number;
}

export interface PatchPhaseResult {
  readonly attempted: number;
  readonly uploaded: number;
  readonly skipped: number;
  /**
   * Size of the new launch bundle in bytes (the bspatch newfile). `undefined`
   * when nothing was diffed: no bases, or the bundle on disk is not the
   * published one any more. The denominator for savings%.
   */
  readonly newBundleBytes: number | undefined;
  /** Sum of every successfully-uploaded patch's byte size. */
  readonly totalPatchBytes: number;
  /**
   * Best (largest) savings ratio across uploaded patches, in [0, 1]. A patch
   * that is N% smaller than the full bundle has savingsPct = N/100. `undefined`
   * when nothing uploaded or the new bundle size is unknown — savings cannot be
   * computed without the denominator.
   */
  readonly bestSavingsPct: number | undefined;
}

const nothingUploaded = (attempted: number): PatchPhaseResult => ({
  attempted,
  uploaded: 0,
  skipped: attempted,
  newBundleBytes: undefined,
  totalPatchBytes: 0,
  bestSavingsPct: undefined,
});

/**
 * The published bundle's own copy in the work directory. With `--input-dir` the
 * original is the user's file, which another build may rewrite while the bases
 * download; a patch made from other bytes fails the hash check on every device.
 */
const copyPublishedBundle = (input: RunPatchPhaseInput) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const bundlePath = path.join(input.workDir, "new.bundle");
    yield* fileSystem.copyFile(input.newLaunchPath, bundlePath);
    const { sha256, byteSize } = yield* sha256File(bundlePath);
    if (sha256Namespaced(LAUNCH_CONTENT_TYPE, sha256) !== input.newLaunchAssetHash) {
      return yield* new BsdiffError({
        message: `${input.newLaunchPath} changed after it was published.`,
      });
    }
    return { bundlePath, byteSize };
  });

// savingsPct = 1 - patchBytes/newBundleBytes, clamped to [0, 1]. A patch larger
// than the full bundle (negative savings) clamps to 0 — we never advertise a
// "negative saving". Returns undefined when the denominator is unknown/zero so
// callers omit savings rather than print a misleading 0%.
export const computeSavingsPct = (
  patchBytes: number,
  newBundleBytes: number | undefined,
): number | undefined => {
  if (newBundleBytes === undefined || newBundleBytes <= 0) {
    return undefined;
  }
  const ratio = 1 - patchBytes / newBundleBytes;
  return Math.max(0, ratio);
};

// Render a savings ratio in [0,1] as a whole-percent string (e.g. 0.94 → "94").
// Rounds to the nearest integer for the human line + table.
export const formatSavingsPct = (savingsPct: number): string =>
  String(Math.round(savingsPct * 100));

/** The update is live by now: a slow lookup costs the patches, not the result of the publish. */
const PATCH_BASES_TIMEOUT = "15 seconds";

// Compute + upload one bsdiff patch per base, best-effort. A failure on any
// single base (download mismatch, bsdiff error, upload failure) is logged and
// swallowed so it never fails the publish — patches are an optimization, the
// full bundle is always served on a patch miss (resolve-bundle.ts).
//
// SLOT: called from publishPlatform AFTER api.updates.create returns the new id.
export const runPatchPhase = (
  input: RunPatchPhaseInput,
): Effect.Effect<
  PatchPhaseResult,
  AuthRequiredError,
  | ApiClientService
  | BsdiffService
  | PatchUploader
  | PresignedDownloadClient
  | ConfigStore
  | FileSystem.FileSystem
  | OutputMode
> =>
  Effect.gen(function* () {
    const api = yield* apiClient;
    const configStore = yield* ConfigStore;
    const bsdiff = yield* BsdiffService;
    const downloader = yield* PresignedDownloadClient;
    const uploader = yield* PatchUploader;
    const fileSystem = yield* FileSystem.FileSystem;
    const serverBaseUrl = yield* configStore.getBaseUrl;

    yield* fileSystem.makeDirectory(input.workDir, { recursive: true }).pipe(Effect.ignore);

    const candidates = yield* api.updates
      .listPatchBases({
        query: {
          projectId: input.projectId,
          // Resolve the base set by channel. `branch.create` auto-creates a
          // same-named channel (ensureBranchChannel), so the server resolves
          // this to the branch id. Passing both branchId+channel undefined would
          // make the server reject with BadRequest and yield zero candidates.
          channel: input.branch,
          runtimeVersion: input.runtimeVersion,
          platform: input.platform,
          // baseWindow=0 means "diff the embedded baseline only" (no recent
          // window). The update just published is the newest row, so ask for one
          // more than the window; selectBaseWindow drops that row again. This
          // also never sends limit=0, which the server's clampPatchBaseLimit
          // would replace with its default (10). The embedded baseline is
          // force-included server-side regardless of limit.
          limit: input.baseWindow + 1,
        },
      })
      .pipe(
        Effect.timeout(PATCH_BASES_TIMEOUT),
        Effect.orElseSucceed(() => []),
      );

    const bases = selectBaseWindow(candidates, {
      newUpdateId: input.newUpdateId,
      newLaunchAssetHash: input.newLaunchAssetHash,
      maxRecent: input.baseWindow,
    });

    if (bases.length === 0) {
      yield* printHuman("No patch bases available; skipping patch generation.");
      return nothingUploaded(0);
    }

    const published = yield* copyPublishedBundle(input).pipe(
      Effect.catch((error) =>
        printHuman(`Skipping patch generation: ${formatCause(error)}`).pipe(Effect.as(undefined)),
      ),
    );
    if (published === undefined) {
      return nothingUploaded(bases.length);
    }
    const newBundleBytes = published.byteSize;

    // Requirement 5: surface the base-window bound so a capped window is never a
    // silent truncation — show how many candidates the server returned vs how
    // many we will actually diff (selectBaseWindow may cap recent to baseWindow).
    yield* printHuman(
      `Diffing against ${bases.length} base(s) (window=${input.baseWindow}; ${candidates.length} candidate(s) available).`,
    );

    const outcomes = yield* Effect.forEach(
      bases,
      (base, index) =>
        Effect.gen(function* () {
          const basePath = path.join(input.workDir, `base-${index}.bundle`);
          const patchPath = path.join(input.workDir, `patch-${index}.bsdiff`);
          const baseUrl = launchBundleUrl({
            serverBaseUrl,
            projectId: input.projectId,
            updateId: base.updateId,
            hash: base.launchAssetHash,
          });

          // Marked so the server does not count it as a device download.
          yield* downloader.downloadToFile({
            url: baseUrl,
            outPath: basePath,
            expectedLaunchAssetHash: base.launchAssetHash,
            headers: { [PATCH_BASE_FETCH_HEADER]: PATCH_BASE_FETCH_PURPOSE },
          });

          yield* bsdiff.diff({
            baseFilePath: basePath,
            newFilePath: published.bundlePath,
            outPath: patchPath,
          });

          const { byteSize } = yield* sha256File(patchPath);
          if (!deltaWorthIt(byteSize, newBundleBytes)) {
            return yield* new BsdiffError({
              message: `the patch (${byteSize} bytes) is ${Math.round((byteSize / newBundleBytes) * 100)}% of the full bundle and saves too little.`,
            });
          }

          const { key } = yield* uploader.uploadPatch({
            projectId: input.projectId,
            runtimeVersion: input.runtimeVersion,
            platform: input.platform,
            fromUpdateId: base.updateId,
            toUpdateId: input.newUpdateId,
            patchFilePath: patchPath,
            byteSize,
          });

          const savingsPct = computeSavingsPct(byteSize, newBundleBytes);
          const savingsSuffix =
            savingsPct === undefined ? "" : `, ${formatSavingsPct(savingsPct)}% smaller`;
          yield* printHuman(
            `  patch ${base.updateId} -> ${input.newUpdateId}${base.isEmbedded ? " (embedded baseline)" : ""}: uploaded ${key} (${byteSize} bytes${savingsSuffix})`,
          );
          return { kind: "uploaded", byteSize, savingsPct } as const;
        }).pipe(
          Effect.catch((error) =>
            printHuman(`  skipped base ${base.updateId}: ${formatCause(error)}`).pipe(
              Effect.as({ kind: "skipped" } as const),
            ),
          ),
        ),
      { concurrency: input.concurrency },
    );

    const uploadedOutcomes = outcomes.filter(
      (outcome): outcome is Extract<typeof outcome, { kind: "uploaded" }> =>
        outcome.kind === "uploaded",
    );
    const uploaded = uploadedOutcomes.length;
    const totalPatchBytes = uploadedOutcomes.reduce((sum, outcome) => sum + outcome.byteSize, 0);
    // Best (largest) savings across uploaded patches. undefined when nothing
    // uploaded or the new-bundle size was unknown (savingsPct never computed).
    const savingsValues = uploadedOutcomes
      .map((outcome) => outcome.savingsPct)
      .filter((value): value is number => value !== undefined);
    const bestSavingsPct = savingsValues.length === 0 ? undefined : Math.max(...savingsValues);

    return {
      attempted: bases.length,
      uploaded,
      skipped: bases.length - uploaded,
      newBundleBytes,
      totalPatchBytes,
      bestSavingsPct,
    } as const;
  });
