import { compact } from "@better-update/type-guards";
import { Effect, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import { requireServerFeature } from "../../application/server-support";
import { drainPages } from "../../lib/drain-cursor";
import { InvalidArgumentError } from "../../lib/exit-codes";
import { printHuman, printHumanTable } from "../../lib/output";
import { optionalFlag, rolloutPercentageFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { noteIfInterrupted } from "../../lib/run-in-order";
import { apiClient } from "../../services/api-client";
import { publishedGroup } from "./helpers";

import type { Platform } from "../../lib/build-profile";
import type { ApiClient } from "../../services/api-client";

interface SourceArgs {
  readonly group?: string | undefined;
  readonly update?: string | undefined;
  readonly branch?: string | undefined;
  readonly channel?: string | undefined;
  readonly platform?: Platform | undefined;
  readonly "project-id"?: string | undefined;
}

interface ResolvedSource {
  readonly sourceGroupId?: string | undefined;
  readonly sourceUpdateId?: string | undefined;
}

const ensureSingleSource = (args: SourceArgs) => {
  const provided = [args.group, args.update, args.branch, args.channel].filter(
    (value) => value !== undefined && value.length > 0,
  );
  if (provided.length === 0) {
    return Effect.fail(
      new InvalidArgumentError({
        message: "Pass one of --group, --update, --branch, or --channel to pick a source.",
      }),
    );
  }
  if (provided.length > 1) {
    return Effect.fail(
      new InvalidArgumentError({
        message: "Pass only one of --group, --update, --branch, or --channel.",
      }),
    );
  }
  return Effect.void;
};

interface SourceBranch {
  readonly id: string;
  /** How to name it in an error: the flag the user passed. */
  readonly label: string;
}

const sourceBranchOfChannel = (api: ApiClient, projectId: string, channelName: string) =>
  Effect.gen(function* () {
    const channels = yield* drainPages((page) =>
      api.channels.list({ query: { projectId, limit: 100, page } }),
    );
    const channel = channels.find((entry) => entry.name === channelName);
    if (!channel) {
      return yield* new InvalidArgumentError({
        message: `Channel "${channelName}" not found.`,
      });
    }
    return {
      id: channel.branchId,
      label: `the branch of channel "${channelName}"`,
    } satisfies SourceBranch;
  });

const sourceBranchByName = (api: ApiClient, projectId: string, branchName: string) =>
  Effect.gen(function* () {
    const branches = yield* drainPages((page) =>
      api.branches.list({ query: { projectId, limit: 100, page } }),
    );
    const branch = branches.find((entry) => entry.name === branchName);
    if (!branch) {
      return yield* new InvalidArgumentError({
        message: `Branch "${branchName}" not found in project.`,
      });
    }
    return { id: branch.id, label: `branch "${branchName}"` } satisfies SourceBranch;
  });

/**
 * An update at 0% was pulled, and a copy of it would be live again. Nothing older
 * is taken in its place: what the user meant to copy is their call.
 */
const pulledSource = (
  pulled: { readonly id: string; readonly platform: string },
  branch: SourceBranch,
  advice: string,
) =>
  new InvalidArgumentError({
    message: `The newest update on ${branch.label} is pulled: ${pulled.id} (${pulled.platform}) is at 0%. Nothing was published. ${advice}`,
  });

const latestOnBranch = (
  api: ApiClient,
  params: {
    readonly projectId: string;
    readonly branch: SourceBranch;
    readonly platform: Platform | undefined;
  },
) =>
  Effect.gen(function* () {
    const { projectId, branch, platform } = params;
    // The server filters by platform: on a busy branch the newest updates can
    // all be of the other one.
    const { items } = yield* api.updates.list({
      query: { projectId, branchId: [branch.id], limit: 1, ...compact({ platform }) },
    });
    const [latest] = items;
    if (latest === undefined) {
      return yield* new InvalidArgumentError({
        message: `No updates found on ${branch.label}${
          platform === undefined ? "" : ` for platform ${platform}`
        }.`,
      });
    }
    const pickSource = "Name the one to copy with --group or --update.";
    if (platform !== undefined) {
      return latest.rolloutPercentage === 0
        ? yield* pulledSource(latest, branch, pickSource)
        : ({ sourceUpdateId: latest.id } satisfies ResolvedSource);
    }
    // The whole group is copied, and only one of its platforms may be pulled.
    const group = yield* publishedGroup(api, latest.groupId);
    const pulled = group.find((update) => update.rolloutPercentage === 0);
    if (pulled !== undefined) {
      const live = group.find((update) => update.rolloutPercentage > 0);
      return yield* pulledSource(
        pulled,
        branch,
        live === undefined
          ? pickSource
          : `Copy only the other platform with --platform ${live.platform}, or name a source with --group or --update.`,
      );
    }
    return { sourceGroupId: latest.groupId } satisfies ResolvedSource;
  });

const platformOfGroup = (api: ApiClient, groupId: string, platform: Platform) =>
  Effect.gen(function* () {
    const updates = yield* publishedGroup(api, groupId);
    const target = updates.find((update) => update.platform === platform);
    if (target === undefined) {
      return yield* new InvalidArgumentError({
        message: `Group ${groupId} has no ${platform} update.`,
      });
    }
    return { sourceUpdateId: target.id } satisfies ResolvedSource;
  });

/** Only a branch or channel name needs a project; ids name their update on their own. */
export const resolveSource = (api: ApiClient, args: SourceArgs) =>
  Effect.gen(function* () {
    const { group, update, branch, channel, platform } = args;
    if (group !== undefined && group.length > 0) {
      return platform === undefined
        ? ({ sourceGroupId: group } satisfies ResolvedSource)
        : yield* platformOfGroup(api, group, platform);
    }
    if (update !== undefined && update.length > 0) {
      return { sourceUpdateId: update } satisfies ResolvedSource;
    }
    const projectId = args["project-id"] ?? (yield* readProjectId);
    if (channel !== undefined && channel.length > 0) {
      const source = yield* sourceBranchOfChannel(api, projectId, channel);
      return yield* latestOnBranch(api, { projectId, branch: source, platform });
    }
    if (branch === undefined || branch.length === 0) {
      return yield* new InvalidArgumentError({ message: "Missing --branch <branchName>" });
    }
    const source = yield* sourceBranchByName(api, projectId, branch);
    return yield* latestOnBranch(api, { projectId, branch: source, platform });
  });

interface DestinationArgs {
  readonly "to-branch"?: string | undefined;
  readonly "to-channel"?: string | undefined;
}

interface ResolvedDestination {
  readonly destinationBranchId?: string | undefined;
  readonly destinationChannel?: string | undefined;
}

const ensureSingleDestination = (args: DestinationArgs) => {
  const provided = [args["to-branch"], args["to-channel"]].filter(
    (value) => value !== undefined && value.length > 0,
  );
  if (provided.length === 0) {
    return Effect.fail(
      new InvalidArgumentError({
        message: "Pass --to-branch <id> or --to-channel <name> to choose a destination.",
      }),
    );
  }
  if (provided.length > 1) {
    return Effect.fail(
      new InvalidArgumentError({
        message: "Pass only one of --to-branch or --to-channel.",
      }),
    );
  }
  return Effect.void;
};

const resolveDestination = (args: DestinationArgs): ResolvedDestination => {
  if (args["to-branch"] !== undefined && args["to-branch"].length > 0) {
    return { destinationBranchId: args["to-branch"] };
  }
  return { destinationChannel: args["to-channel"] };
};

/** Checked before anything is published: a copy is live the moment it exists. */
const requireRolloutSupport = (percentage: number | undefined) =>
  percentage === undefined || percentage === 100
    ? Effect.void
    : requireServerFeature({
        feature: "republishRollout",
        refusal: `This server cannot start a republished update at ${String(percentage)}%: it would go to every device first. Nothing was published.`,
        makeError: (message) => new InvalidArgumentError({ message }),
      });

export const republishCommand = Command.make(
  "republish",
  {
    group: Flag.String("group").pipe(
      Flag.withDescription("Source group ID (republish both platforms together)"),
      optionalFlag,
    ),
    update: Flag.String("update").pipe(
      Flag.withDescription("Source update ID (republish a single platform)"),
      optionalFlag,
    ),
    branch: Flag.String("branch").pipe(
      Flag.withDescription("Source branch name — republish the latest update group on this branch"),
      optionalFlag,
    ),
    channel: Flag.String("channel").pipe(
      Flag.withDescription(
        "Source channel — republish the latest update group on the channel's branch",
      ),
      optionalFlag,
    ),
    platform: Flag.Literals("platform", ["ios", "android"]).pipe(
      Flag.withDescription(
        "When using --branch/--channel/--group, restrict to a single platform's update id",
      ),
      optionalFlag,
    ),
    "to-branch": Flag.String("to-branch").pipe(
      Flag.withDescription("Destination branch ID"),
      optionalFlag,
    ),
    "to-channel": Flag.String("to-channel").pipe(
      Flag.withDescription("Destination channel name (resolves to the channel's mapped branch)"),
      optionalFlag,
    ),
    message: Flag.String("message").pipe(
      Flag.withDescription("Override the update message"),
      optionalFlag,
    ),
    "rollout-percentage": rolloutPercentageFlag(
      "Rollout percentage (1-100) the republished updates start at",
    ),
    // An empty value (an unset CI variable) must not fall back to the linked
    // project: the operator named another one.
    "project-id": Flag.String("project-id").pipe(
      Flag.withSchema(Schema.NonEmptyString),
      Flag.withDescription(
        "Project to look up --branch/--channel in (default: the linked project)",
      ),
      optionalFlag,
    ),
  },
  Effect.fn(
    function* (args) {
      yield* ensureSingleSource(args);
      yield* ensureSingleDestination(args);
      const rolloutPercentage = args["rollout-percentage"];
      yield* requireRolloutSupport(rolloutPercentage);

      const api = yield* apiClient;
      const source = yield* resolveSource(api, args);
      const destination = resolveDestination(args);

      const result = yield* api.updates
        .republish({
          payload: {
            ...source,
            ...destination,
            ...compact({ message: args.message, rolloutPercentage }),
          },
        })
        .pipe(noteIfInterrupted("the republished update(s)"));

      yield* printHuman(`Republished ${String(result.updates.length)} update(s).`);
      yield* printHumanTable(
        ["ID", "Platform", "Runtime version", "Group ID"],
        result.updates.map((update) => [
          update.id,
          update.platform,
          update.runtimeVersion,
          update.groupId,
        ]),
      );
      return result;
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Copy an existing update (group, single update, or latest on a branch) to another branch or channel, preserving the runtime version",
  ),
);
