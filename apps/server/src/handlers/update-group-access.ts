// Group ids are chosen by the client, so the rows of one group may sit on
// several branches, even of several projects. Whoever reads, copies or deletes a
// group goes through here and is checked on every branch it touches.

import { Effect } from "effect";
import { uniq } from "es-toolkit";

import { assertProjectOwnership } from "../auth/ownership";
import { assertAccess } from "../auth/policy";
import { NotFound } from "../errors";
import { BranchRepo, UpdateRepo } from "../repositories";

/**
 * Check `update:<action>` on each branch the updates are on; returns the branches.
 * `label` is what the caller asked for by id, for the 404 of another organization.
 */
export const assertUpdatesAccess = (
  updates: readonly { readonly branchId: string }[],
  action: "read" | "delete",
  label = "Update group",
) =>
  Effect.forEach(uniq(updates.map((update) => update.branchId)), (branchId) =>
    Effect.gen(function* () {
      const branch = yield* BranchRepo.use((repo) => repo.findById({ id: branchId }));
      yield* assertProjectOwnership(branch.projectId, label);
      yield* assertAccess("update", action, {
        kind: "environment",
        projectId: branch.projectId,
        environment: branch.name,
      });
      return branch;
    }),
  );

export const findUpdateGroup = (groupId: string) =>
  Effect.gen(function* () {
    const updates = yield* UpdateRepo.use((repo) => repo.findByGroupId({ groupId }));
    if (updates.length === 0) {
      return yield* new NotFound({ message: "Update group not found" });
    }
    return updates;
  });
