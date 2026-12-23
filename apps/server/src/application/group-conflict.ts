import { Effect } from "effect";

import { UpdateRepo } from "../repositories";

import type { Platform } from "../models";

/**
 * Why an update cannot join its group, or null. The client chooses the group id
 * and every group operation acts on all of its rows, so a group stays on one
 * branch and holds one update per platform and runtime version: a row added
 * later would be promoted or deleted with updates its publisher has no say over.
 *
 * This keeps groups intact, it does not authorize anything. Publishes to
 * different branches do not wait for each other, and older rows may already be
 * mixed, so whoever acts on a group still checks each of its branches.
 */
export const groupConflict = (params: {
  readonly id?: string | undefined;
  readonly groupId: string;
  /** Null when the branch does not exist yet. */
  readonly branchId: string | null;
  readonly platform: Platform;
  readonly runtimeVersion: string;
}) =>
  Effect.gen(function* () {
    const { groupId, platform, runtimeVersion } = params;
    const members = yield* UpdateRepo.use((repo) => repo.findGroupMembers({ groupId }));
    // Registering an embedded baseline again replaces the row with its own id.
    const others = members.filter((member) => member.id !== params.id);

    if (others.some((member) => member.branchId !== params.branchId)) {
      return `Update group "${groupId}" already belongs to another branch. Publish with a new group id.`;
    }
    const published = others.find(
      (member) => member.platform === platform && member.runtimeVersion === runtimeVersion,
    );
    // Mostly the same publish, sent again because its answer was lost. A new
    // group id would then publish the same content twice.
    return published === undefined
      ? null
      : `Update ${published.id} is already live on this branch: it holds ${platform} and runtime version ${runtimeVersion} of update group "${groupId}". If an earlier attempt lost its response, that attempt published it and there is nothing left to do. To publish something else, use a new group id.`;
  });
