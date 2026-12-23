import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { printList } from "../../lib/output";
import { optionalFlag, optionalPositiveIntFlag, positiveIntFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { resolveBranchId } from "./helpers";

export const listCommand = Command.make(
  "list",
  {
    branch: Flag.String("branch").pipe(Flag.withDescription("Filter by branch name"), optionalFlag),
    platform: Flag.Literals("platform", ["ios", "android"]).pipe(
      Flag.withDescription("Filter by platform"),
      optionalFlag,
    ),
    limit: positiveIntFlag("limit", { description: "Max rows, at most 100", defaultValue: 20 }),
    offset: optionalPositiveIntFlag("offset", "Pagination offset (page number, 1-based)"),
  },
  Effect.fn(function* (args) {
    const { limit } = args;
    const page = args.offset;
    const projectId = yield* readProjectId;
    const api = yield* apiClient;
    const branchId = args.branch ? yield* resolveBranchId(api, projectId, args.branch) : undefined;

    const { items } = yield* api.updates.list({
      query: {
        projectId,
        limit,
        ...compact({
          branchId: branchId ? [branchId] : undefined,
          platform: args.platform,
          page,
        }),
      },
    });

    yield* printList(
      ["Update ID", "Group", "Branch", "Platform", "Runtime", "Rollout", "Rollback", "Created"],
      items.map((item) => [
        item.id,
        item.groupId,
        item.branchName ?? item.branchId,
        item.platform,
        item.runtimeVersion,
        `${String(item.rolloutPercentage)}%`,
        item.isRollback ? "yes" : "no",
        item.createdAt,
      ]),
      "No updates found.",
    );
  }, runCommand()),
).pipe(Command.withDescription("List recent updates"));
