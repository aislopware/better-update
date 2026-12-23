import { Effect } from "effect";
import { Argument, Command } from "effect/cli";

import { printHuman } from "../../lib/output";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { changeGroupRollout } from "./group-rollout";
import { projectGroup } from "./helpers";

export const revertRolloutCommand = Command.make(
  "revert-rollout",
  {
    groupId: Argument.String("groupId").pipe(Argument.withDescription("Update group ID")),
  },
  Effect.fn(
    function* (args) {
      const { groupId } = args;
      const projectId = yield* readProjectId;
      const api = yield* apiClient;
      const updates = yield* projectGroup(api, projectId, groupId);

      const result = yield* changeGroupRollout({
        groupId,
        updates,
        change: (update) => api.updates.revertRollout({ params: { id: update.id } }),
      });

      yield* printHuman(
        `Reverted rollout for ${String(updates.length)} update(s) in group ${groupId}.`,
      );
      return result;
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Revert in-progress rollout for every update in a group"));
