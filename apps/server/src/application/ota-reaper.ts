import { DEFAULT_PATCH_BASE_WINDOW } from "@better-update/expo-protocol";
import { Effect, Random } from "effect";
import { chunk, sum, sumBy } from "es-toolkit";

import { GC_BATCH_SIZE } from "../domain/gc-utils";
import { isPatchReapEligible, selectReapableGroups } from "../domain/ota-reaper";
import { parsePatchKey } from "../lib/patch-key";
import {
  BundleRepo,
  ChannelRepo,
  DebugArtifactRepo,
  ProjectRepo,
  UpdateRepo,
} from "../repositories";
import { deleteSourcemapObjects } from "./update-storage";

import type { BundleObjectListing } from "../repositories/bundle";

// OTA retention GC — multi-repo orchestration (Effect.gen, yields repositories/
// ports only; no cloudflare/ concrete adapters, no env.* direct access). Two
// programs that reapProjects runs for each project.
//
//   updates      — delete update rows + their private-bucket sourcemaps beyond
//                  the UPDATE_RETENTION window, honoring the safety invariant.
//                  Their assets are left to sweepUnlinkedAssets.
//   patches      — sweep ASSETS_BUCKET `patches/` for orphaned/stale bsdiff
//                  blobs (no D1 row) beyond the PATCH_RETENTION window.
//
// A project's updates MUST be reaped before its patches, so the patch sweep's
// surviving-update set (which is per project) reflects this run's deletions.

// Protect at least the publish DEFAULT patch-base window of recent bases per
// tuple from update reaping (clause 5), and the update they are bases of: it is
// the newest row and counts too. Sourced from the shared
// @better-update/expo-protocol constant the CLI's `--patch-base-window` default
// also uses, so the two can never drift. NOTE: `--patch-base-window` is a
// per-publish CLI flag, not persisted server-side, so a project that publishes
// with a LARGER window may have bases beyond this limit reaped once past
// PATCH_RETENTION — those patches degrade to a full-bundle fallback and are
// regenerable, so this is an accepted, conservative bound (see the constant's
// doc comment).
const PATCH_BASE_PROTECT_LIMIT = DEFAULT_PATCH_BASE_WINDOW + 1;

export interface ReapProjectsResult {
  readonly updatesDeleted: number;
  readonly patchesDeleted: number;
  /** Projects this invocation went through, including the failed ones. */
  readonly projectsProcessed: number;
  /**
   * Projects whose reap failed (each is logged); the next cron retries them. Per
   * reap, because one project can fail in both and a sum would count it twice.
   */
  readonly updateProjectsFailed: number;
  readonly patchProjectsFailed: number;
  /** The project list itself could not be read, so no project was gone through. */
  readonly projectListFailed: boolean;
}

/** One reap of one project. A failure is logged, so it cannot end the run for the others. */
const reapOrLog = <Requirements>(
  pass: "patches" | "updates",
  projectId: string,
  reap: Effect.Effect<number, never, Requirements>,
) =>
  reap.pipe(
    Effect.map((deleted) => ({ deleted, failed: 0 })),
    Effect.catchCause((cause) =>
      Effect.logError("OTA GC failed for a project", { pass, projectId }, cause).pipe(
        Effect.as({ deleted: 0, failed: 1 }),
      ),
    ),
  );

/**
 * Reap every project, one after the other. A run can be cut short by D1's
 * per-invocation query limit: the order is random, because with a fixed one the
 * same projects at the end would never be cleaned, and each project gets both its
 * reaps in turn, because after a first round over all projects the second would
 * never find a query left.
 */
export const reapProjects = (params: { readonly cutoff: string; readonly patchCutoff: string }) =>
  Effect.gen(function* () {
    const projectRepo = yield* ProjectRepo;
    const listed = yield* projectRepo.listAllIds().pipe(
      Effect.map((projectIds) => ({ projectIds, projectListFailed: false })),
      Effect.catchCause((cause) =>
        Effect.logError("OTA GC could not list the projects", cause).pipe(
          Effect.as({ projectIds: [], projectListFailed: true }),
        ),
      ),
    );

    const results = yield* Effect.forEach(
      yield* Random.shuffle(listed.projectIds),
      (projectId) =>
        Effect.all({
          updates: reapOrLog(
            "updates",
            projectId,
            reapProjectUpdates({ projectId, cutoff: params.cutoff }),
          ),
          patches: reapOrLog(
            "patches",
            projectId,
            reapProjectPatches({ projectId, patchCutoff: params.patchCutoff }),
          ),
        }),
      { concurrency: 1 },
    );

    return {
      updatesDeleted: sumBy(results, ({ updates }) => updates.deleted),
      patchesDeleted: sumBy(results, ({ patches }) => patches.deleted),
      projectsProcessed: results.length,
      updateProjectsFailed: sumBy(results, ({ updates }) => updates.failed),
      patchProjectsFailed: sumBy(results, ({ patches }) => patches.failed),
      projectListFailed: listed.projectListFailed,
    } satisfies ReapProjectsResult;
  });

/**
 * Compute the keep-id guard for a project: the manifest-servable updates
 * (channel-current / reachable-branch newest TWO per tuple — the serving layer's
 * LIMIT-2 rollout-fallback window) UNION current patch-base ids. These ids are
 * filtered out of the reap candidates in JS (NOT bound into SQL — the set can
 * grow without bound and must never hit D1's parameter ceiling).
 */
const collectProjectKeepIds = (projectId: string) =>
  Effect.gen(function* () {
    const channelRepo = yield* ChannelRepo;
    const updateRepo = yield* UpdateRepo;

    const reachableBranchIds = yield* channelRepo.listReachableBranchIdsByProject({ projectId });
    const servableIds = yield* updateRepo.findServableUpdateIdsForBranches({
      branchIds: reachableBranchIds,
    });
    const patchBaseIds = yield* updateRepo.findPatchBaseUpdateIdsByProject({
      projectId,
      limit: PATCH_BASE_PROTECT_LIMIT,
    });

    return new Set([...servableIds, ...patchBaseIds]);
  });

/**
 * (A) Reap a project's updates older than `cutoff`. First decide and then delete:
 * read every candidate, drop the keep guard, keep only whole groups, and delete
 * those in batches. Deciding once is safe because the newest servable rows
 * of a tuple are never candidates, so deleting one candidate cannot turn another
 * into the served one.
 */
const reapProjectUpdates = (params: { readonly projectId: string; readonly cutoff: string }) =>
  Effect.gen(function* () {
    const updateRepo = yield* UpdateRepo;
    const candidates = yield* updateRepo.findReapableUpdates(params);
    // Most projects have nothing to reap on most nights: skip the keep-id reads.
    if (candidates.length === 0) {
      return 0;
    }

    const keepIds = yield* collectProjectKeepIds(params.projectId);
    // Batches of whole groups, so an interrupted run never splits one.
    const batches = chunk([...selectReapableGroups(candidates, keepIds)], GC_BATCH_SIZE);
    const totals = yield* Effect.forEach(batches, (groups) => reapUpdateBatch(groups.flat()), {
      concurrency: 1,
    });
    return sum(totals);
  });

const reapUpdateBatch = (updateIds: readonly string[]) =>
  Effect.gen(function* () {
    // Read BEFORE the delete: the update_sourcemaps rows cascade away with it.
    const debugRepo = yield* DebugArtifactRepo;
    const sourcemapKeys = yield* debugRepo.listSourcemapR2KeysByUpdateIds({ updateIds });

    const updateRepo = yield* UpdateRepo;
    const { updatesDeleted } = yield* updateRepo.deleteUpdateRows({ updateIds });

    // Sourcemaps are per update in the private builds bucket, never shared, so
    // they need no orphan check.
    yield* deleteSourcemapObjects(sourcemapKeys);
    return updatesDeleted;
  });

/**
 * (B) Sweep stale/orphaned bsdiff patch blobs beyond `patchCutoff`. Patches have
 * no D1 row, so enumerate `patches/{projectId}/` and cross-reference each key's
 * parsed (from, to) against the post-reap surviving-update set and the current
 * patch-base set. Conservative: KEEP within TTL; reap only on unambiguous
 * absence. Runs AFTER reapProjectUpdates so survivors reflect this run's deletions.
 */
const reapProjectPatches = (params: { readonly projectId: string; readonly patchCutoff: string }) =>
  Effect.gen(function* () {
    // Read once, and only when a patch is past the TTL: most projects have none.
    const references = yield* Effect.cached(loadPatchReferences(params.projectId));

    return yield* sweepPatchPage(
      {
        prefix: `patches/${params.projectId}/`,
        patchCutoff: params.patchCutoff,
        references,
      },
      { cursor: undefined, patchesDeleted: 0 },
    );
  });

interface PatchReferences {
  readonly survivingSet: ReadonlySet<string>;
  readonly baseSet: ReadonlySet<string>;
}

/**
 * Survivors + valid bases at PROJECT scope (the patch key carries no branch
 * segment, so resolve survivors/bases across the whole project; only reap on
 * unambiguous absence). Ids are lowercased to match the on-disk key.
 */
const loadPatchReferences = (projectId: string) =>
  Effect.gen(function* () {
    const updateRepo = yield* UpdateRepo;
    const survivingIds = yield* updateRepo.findSurvivingUpdateIdsByProject({ projectId });
    const baseIds = yield* updateRepo.findPatchBaseUpdateIdsByProject({
      projectId,
      limit: PATCH_BASE_PROTECT_LIMIT,
    });
    return {
      survivingSet: new Set(survivingIds.map((id) => id.toLowerCase())),
      baseSet: new Set(baseIds.map((id) => id.toLowerCase())),
    } satisfies PatchReferences;
  });

interface PatchSweepState {
  readonly cursor: string | undefined;
  readonly patchesDeleted: number;
}

/**
 * One R2 list page of patch objects, recursing while the listing is truncated.
 * Recursion (rather than v3's `Effect.iterate`) is the v4 idiom for cursor
 * loops, and `Effect.flatMap` keeps it stack-safe.
 */
const sweepPatchPage = (
  params: {
    readonly prefix: string;
    readonly patchCutoff: string;
    readonly references: Effect.Effect<PatchReferences, never, UpdateRepo>;
  },
  state: PatchSweepState,
): Effect.Effect<number, never, BundleRepo | UpdateRepo> =>
  Effect.gen(function* () {
    const bundleRepo = yield* BundleRepo;
    const listed = yield* bundleRepo.listObjects(
      state.cursor === undefined
        ? { prefix: params.prefix }
        : { prefix: params.prefix, cursor: state.cursor },
    );

    const expired = listed.objects.filter(
      (object) => object.uploaded.toISOString() < params.patchCutoff,
    );
    const eligibleKeys =
      expired.length === 0
        ? []
        : findReapablePatchKeys(expired, yield* params.references, params.patchCutoff);

    // One R2 list page, so within the limit of a single R2 delete.
    yield* bundleRepo.deleteObjects({ keys: eligibleKeys });

    const patchesDeleted = state.patchesDeleted + eligibleKeys.length;
    return listed.truncated
      ? yield* sweepPatchPage(params, { cursor: listed.cursor, patchesDeleted })
      : patchesDeleted;
  });

const findReapablePatchKeys = (
  objects: readonly BundleObjectListing[],
  references: PatchReferences,
  cutoff: string,
): readonly string[] =>
  objects
    .filter((object) => {
      const parsed = parsePatchKey(object.key);
      return isPatchReapEligible({
        uploadedAt: object.uploaded.toISOString(),
        parsed,
        // A malformed key (parsed === null) is treated as junk by the predicate;
        // the cross-ref flags below are only consulted when parsed is non-null.
        toSurvives: parsed !== null && references.survivingSet.has(parsed.toUpdateId),
        fromSurvives: parsed !== null && references.survivingSet.has(parsed.fromUpdateId),
        fromIsValidBase: parsed !== null && references.baseSet.has(parsed.fromUpdateId),
        cutoff,
      });
    })
    .map((object) => object.key);
