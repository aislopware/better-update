import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { parseRolloutPercentage } from "../../lib/cli-schemas";
import { printHuman } from "../../lib/output";
import { optionalArgument, optionalFlag, rolloutPercentageFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { promptSelect, promptText } from "../../lib/prompts";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { changeGroupRollout } from "./group-rollout";
import { projectGroup, resolveBranchId, UpdateCommandError } from "./helpers";

import type { ApiClient } from "../../services/api-client";

const promptGroupId = (api: ApiClient, projectId: string, branchName: string | undefined) =>
  Effect.gen(function* () {
    const branchId = branchName ? yield* resolveBranchId(api, projectId, branchName) : undefined;
    const { items } = yield* api.updates.list({
      query: {
        projectId,
        limit: 50,
        ...compact({ branchId: branchId ? [branchId] : undefined }),
      },
    });
    const groups = new Map<string, { readonly groupId: string; readonly message: string | null }>();
    for (const update of items) {
      if (!groups.has(update.groupId)) {
        groups.set(update.groupId, { groupId: update.groupId, message: update.message });
      }
    }
    if (groups.size === 0) {
      return yield* new UpdateCommandError({
        message: "No update groups found to edit.",
      });
    }
    return yield* promptSelect<string>(
      "Select an update group",
      [...groups.values()].map((group) => ({
        value: group.groupId,
        label: `${group.groupId} — ${group.message ?? "(no message)"}`,
      })),
    );
  });

export const editCommand = Command.make(
  "edit",
  {
    groupId: Argument.String("groupId").pipe(
      Argument.withDescription("Update group ID"),
      optionalArgument,
    ),
    branch: Flag.String("branch").pipe(
      Flag.withDescription("Filter interactive group selection to a single branch"),
      optionalFlag,
    ),
    "rollout-percentage": rolloutPercentageFlag("New rollout percentage (1-100)"),
  },
  Effect.fn(
    function* (args) {
      const projectId = yield* readProjectId;
      const api = yield* apiClient;

      const groupId = args.groupId ?? (yield* promptGroupId(api, projectId, args.branch));
      const percentage =
        args["rollout-percentage"] ??
        (yield* parseRolloutPercentage(
          yield* promptText("New rollout percentage (1-100)"),
          "rollout-percentage",
        ));

      const updates = yield* projectGroup(api, projectId, groupId);
      const result = yield* changeGroupRollout({
        groupId,
        updates,
        change: (update) =>
          api.updates.editRollout({ params: { id: update.id }, payload: { percentage } }),
      });

      yield* printHuman(
        `Set rollout to ${String(percentage)}% for ${String(updates.length)} update(s) in group ${groupId}.`,
      );
      return result;
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Edit rollout percentage for every update in a group"));
