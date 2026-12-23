import { Effect } from "effect";
import { chunk } from "es-toolkit";

import { D1_IN_PARAM_CHUNK } from "../cloudflare/db";
import { computeCutoff } from "../domain/gc-utils";
import { BuildStorageRepo, BundleRepo, UpdateRepo } from "../repositories";

// Removal of the objects behind update rows. Always row first, object second:
// what fails in between leaves an object nobody links to, never a live update
// without its bytes. Assets are global and content-addressed, so whether one may
// go is decided inside the DELETE statement: a publish that links the hash first
// keeps the row, and one that comes later finds no row and uploads it again.
// What stays open is a client that uploads the same content between the row
// delete and the object delete, so the two always run back to back.

// Well past the 2 hours an upload URL lives: an asset is registered and uploaded
// before the update that links it exists.
const UNLINKED_ASSET_GRACE_DAYS = 2;

// One page is one D1 statement and, being under R2's 1000 keys per call, one R2
// delete. What a run leaves is still there for the next one.
const SWEEP_PAGE_SIZE = 500;
const SWEEP_MAX_PAGES = 20;

/** Delete objects whose rows are already gone: when that fails, only a log still names them. */
export const deleteOrLog = <Requirements>(
  keys: readonly string[],
  deleteObjects: Effect.Effect<void, never, Requirements>,
) =>
  deleteObjects.pipe(
    Effect.tapCause((cause) =>
      Effect.logError("Could not delete objects whose rows are gone", { keys }, cause),
    ),
  );

/** Delete sourcemaps (private builds bucket) whose rows are already deleted. */
export const deleteSourcemapObjects = (keys: readonly string[]) =>
  deleteOrLog(
    keys,
    BuildStorageRepo.use((repo) => repo.deleteObjects({ keys })),
  );

const deleteAssetObjects = (keys: readonly string[]) =>
  deleteOrLog(
    keys,
    BundleRepo.use((repo) => repo.deleteObjects({ keys })),
  );

/**
 * Delete those of the given assets that no update links to, rows and objects.
 * For an explicit delete, where the bytes should be gone at once; everything
 * else is left to {@link sweepUnlinkedAssets}.
 */
export const deleteUnlinkedAssets = (params: { readonly hashes: readonly string[] }) =>
  Effect.forEach(
    chunk(params.hashes, D1_IN_PARAM_CHUNK),
    (hashes) =>
      UpdateRepo.use((repo) => repo.claimUnlinkedAssets({ hashes })).pipe(
        Effect.flatMap(deleteAssetObjects),
      ),
    { discard: true },
  );

/**
 * Delete assets that no update links to, whatever left them behind: a reaped
 * update, a deleted branch, project or organization, or a publish that never
 * finished. Walks the table by hash, a bounded number per run.
 */
export const sweepUnlinkedAssets = Effect.suspend(() => {
  const createdBefore = computeCutoff(UNLINKED_ASSET_GRACE_DAYS);

  const sweepPage = (
    page: number,
    afterHash: string,
  ): Effect.Effect<number, never, BundleRepo | UpdateRepo> =>
    Effect.gen(function* () {
      const updateRepo = yield* UpdateRepo;
      const claimed = yield* updateRepo.claimUnlinkedAssetPage({
        createdBefore,
        afterHash,
        limit: SWEEP_PAGE_SIZE,
      });
      yield* deleteAssetObjects(claimed.r2Keys);

      return claimed.nextAfterHash === undefined || page === SWEEP_MAX_PAGES
        ? claimed.r2Keys.length
        : claimed.r2Keys.length + (yield* sweepPage(page + 1, claimed.nextAfterHash));
    });

  return sweepPage(1, "");
});
