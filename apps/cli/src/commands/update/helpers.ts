import { Data, Effect } from "effect";
import { orderBy } from "es-toolkit";

import { drainPages } from "../../lib/drain-cursor";
import { resolveNamedResourceId } from "../../lib/resolve-named-resource";

import type { ApiClient } from "../../services/api-client";

export class UpdateCommandError extends Data.TaggedError("UpdateCommandError")<{
  readonly message: string;
}> {}

const listBranches = (api: ApiClient, projectId: string) =>
  drainPages((page) => api.branches.list({ query: { projectId, limit: 100, page } }));

export const resolveBranchId = (api: ApiClient, projectId: string, branchName: string) =>
  listBranches(api, projectId).pipe(
    Effect.flatMap((branches) =>
      resolveNamedResourceId(
        { items: branches, kind: "Branch", name: branchName },
        (message) => new UpdateCommandError({ message }),
      ),
    ),
  );

/**
 * The published updates of a group, iOS first; empty when there is no such
 * group. Embedded baselines are left out: they are never served as updates.
 */
export const publishedGroup = (api: ApiClient, groupId: string) =>
  api.updates.getGroup({ params: { groupId } }).pipe(
    Effect.map((group) => group.items),
    Effect.catchTag("NotFound", () => Effect.succeed([])),
    Effect.map((items) =>
      orderBy(
        items.filter((update) => !update.isEmbedded),
        ["platform"],
        ["desc"],
      ),
    ),
  );

/**
 * The published updates of a group of the linked project. The server finds a
 * group of any project the caller can use, so a mistyped or copied id must not
 * change another project's rollout: only updates on this project's branches count.
 */
export const projectGroup = (api: ApiClient, projectId: string, groupId: string) =>
  Effect.gen(function* () {
    const [updates, branches] = yield* Effect.all(
      [publishedGroup(api, groupId), listBranches(api, projectId)],
      { concurrency: 2 },
    );
    const branchIds = new Set(branches.map((branch) => branch.id));
    const inProject = updates.filter((update) => branchIds.has(update.branchId));
    if (inProject.length === 0) {
      return yield* new UpdateCommandError({ message: `No updates found for group ${groupId}.` });
    }
    return inProject;
  });
