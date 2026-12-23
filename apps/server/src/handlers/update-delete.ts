import { Effect } from "effect";
import { uniq } from "es-toolkit";

import { purgeBaselinePatches } from "../application/embedded-baseline-patches";
import { deleteSourcemapObjects, deleteUnlinkedAssets } from "../application/update-storage";
import { logAudit } from "../audit/logger";
import { PURGE_REPEAT_AFTER_MS, WorkersCache } from "../cloudflare/workers-cache";
import { updateCacheTag } from "../domain/cache-tags";
import { toApiBadRequestReadEffect } from "../http/to-api-effect";
import { requireValue } from "../lib/require-value";
import { DebugArtifactRepo, UpdateRepo } from "../repositories";
import { assertUpdatesAccess, findUpdateGroup } from "./update-group-access";

/**
 * Delete an update group: rows, cached copies, then stored objects. Once the
 * rows are gone a retry only finds a 404, so everything that decides what
 * devices receive comes first, and a failure to remove an object is logged and
 * does not fail the delete.
 */
export const handleDeleteGroup = ({ params }: { readonly params: { readonly groupId: string } }) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      const updates = yield* findUpdateGroup(params.groupId);
      const branches = yield* assertUpdatesAccess(updates, "delete");
      const updateIds = updates.map((update) => update.id);

      // Read before the delete, because the rows that name them go with it:
      // sourcemaps are per update, assets may be shared with other updates.
      const updateRepo = yield* UpdateRepo;
      const debugRepo = yield* DebugArtifactRepo;
      const assetHashes = yield* updateRepo.findAssetHashesForUpdates({ updateIds });
      const sourcemapKeys = yield* debugRepo.listSourcemapR2KeysByUpdateIds({ updateIds });

      const { updatesDeleted } = yield* updateRepo.deleteUpdateRows({
        updateIds,
        servedBranchIds: branches.map((branch) => branch.id),
      });

      // The delete rotated the INTERNAL manifest-cache key; Workers Cache (in
      // front of the Worker) keys full bundles by URL and would keep serving a
      // deleted update's bundle until TTL. Purge its tags so an explicit delete
      // actually removes the bytes from the edge. Purged twice: a bundle
      // response that was already streaming when the first purge ran can still
      // be stored after it.
      const workersCache = yield* WorkersCache;
      yield* workersCache.purgeTags(updateIds.map(updateCacheTag), {
        repeatAfterMs: PURGE_REPEAT_AFTER_MS,
      });

      yield* Effect.forEach(
        uniq(branches.map((branch) => branch.projectId)),
        (projectId) =>
          logAudit({
            action: "update.delete",
            resourceType: "update",
            resourceId: params.groupId,
            projectId,
          }),
        { discard: true },
      );

      yield* deleteSourcemapObjects(sourcemapKeys).pipe(Effect.ignoreCause);
      yield* deleteUnlinkedAssets({ hashes: assetHashes }).pipe(Effect.ignoreCause);
      const projectIds = new Map(branches.map((branch) => [branch.id, branch.projectId]));
      yield* Effect.forEach(
        updates.filter((update) => update.isEmbedded),
        (update) =>
          Effect.flatMap(requireValue(projectIds.get(update.branchId), "projectId"), (projectId) =>
            purgeBaselinePatches({ ...update, projectId }),
          ),
        { discard: true },
      );

      return { deleted: updatesDeleted };
    }),
  );
