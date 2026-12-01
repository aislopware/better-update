import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { readConfigRuntimeVersions } from "../../application/config-runtime-versions";
import { runUpdateRollback } from "../../application/update-rollback";
import { drainPages } from "../../lib/drain-cursor";
import { printHuman, printHumanTable } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { promptSelect, promptText } from "../../lib/prompts";
import { describeRevertRuntime, selectRevertTarget } from "../../lib/revert-target";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { resolveNamedResourceId, UpdateCommandError } from "./helpers";

import type { ConfigRuntimeResolution } from "../../application/config-runtime-versions";
import type { PlatformRuntimeVersions } from "../../lib/revert-target";
import type { ApiClient } from "../../services/api-client";

type RevertChoice = "published" | "embedded";

const promptBranchName = (api: ApiClient, projectId: string) =>
  Effect.gen(function* () {
    const branches = yield* drainPages((page) =>
      api.branches.list({ query: { projectId, limit: 100, page } }),
    );
    if (branches.length === 0) {
      return yield* new UpdateCommandError({
        message: "No branches found in this project.",
      });
    }
    return yield* promptSelect<string>(
      "Which branch to revert?",
      branches.map((branch) => ({ value: branch.name, label: branch.name })),
    );
  });

/**
 * The group `update revert --branch` republishes: the one before the latest
 * group on the reverted runtime version (see `selectRevertTarget`). Refuses
 * rather than guesses when the runtime is unknown and the branch has several.
 */
export const findPreviousGroupOnBranch = (
  api: ApiClient,
  params: {
    readonly projectId: string;
    readonly branchId: string;
    readonly branchName: string;
    readonly platform: "ios" | "android" | "all";
    readonly runtime: ConfigRuntimeResolution;
  },
) =>
  Effect.gen(function* () {
    const { projectId, branchId, branchName, platform, runtime } = params;
    const updates = yield* drainPages((page) =>
      api.updates.list({
        query: {
          projectId,
          branchId: [branchId],
          limit: 100,
          page,
          ...compact({ platform: platform === "all" ? undefined : platform }),
        },
      }),
    );
    const filtered =
      platform === "all" ? updates : updates.filter((entry) => entry.platform === platform);
    const runtimeVersions = runtime._tag === "Resolved" ? runtime.runtimeVersions : undefined;
    const target = selectRevertTarget(filtered, runtimeVersions);
    if (target._tag === "AmbiguousRuntime") {
      const reason = runtime._tag === "Unresolved" ? ` (${runtime.reason})` : "";
      return yield* new UpdateCommandError({
        message: `Branch "${branchName}" has updates for several runtime versions (${target.runtimeVersions.join(", ")}) and the runtime version to revert could not be resolved from the app config${reason}. Pass --runtime-version <version> to choose whose latest update to revert, or --group <groupId>.`,
      });
    }
    if (target._tag === "NoPrevious") {
      const onRuntime =
        runtimeVersions === undefined
          ? ""
          : ` for runtime version ${describeRevertRuntime(runtimeVersions)}`;
      return yield* new UpdateCommandError({
        message: `Branch "${branchName}" does not have a previous update group${onRuntime} to revert to. Use --type embedded to publish a rollback-to-embedded directive instead.`,
      });
    }
    return target.previous.groupId;
  });

const republishGroup = (
  api: ApiClient,
  sourceGroupId: string,
  branchId: string,
  branchName: string,
  message: string | undefined,
) =>
  Effect.gen(function* () {
    yield* printHuman(`Republishing previous group ${sourceGroupId} onto branch "${branchName}".`);
    const result = yield* api.updates.republish({
      payload: {
        sourceGroupId,
        destinationBranchId: branchId,
        ...compact({ message }),
      },
    });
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
    return { type: "published" as const, ...result };
  });

const revertToPublished = (options: {
  readonly api: ApiClient;
  readonly projectId: string;
  readonly branchName: string;
  readonly platform: "ios" | "android" | "all";
  readonly runtimeVersion: string | undefined;
  readonly environment: string;
  readonly message: string | undefined;
}) =>
  Effect.gen(function* () {
    const { api, projectId, branchName, platform } = options;
    const branches = yield* drainPages((page) =>
      api.branches.list({ query: { projectId, limit: 100, page } }),
    );
    const branchId = yield* resolveNamedResourceId({
      items: branches,
      kind: "Branch",
      name: branchName,
    });
    const runtime: ConfigRuntimeResolution =
      options.runtimeVersion === undefined
        ? yield* readConfigRuntimeVersions({ platform, environment: options.environment })
        : {
            _tag: "Resolved",
            runtimeVersions: { ios: options.runtimeVersion, android: options.runtimeVersion },
          };
    const previousGroup = yield* findPreviousGroupOnBranch(api, {
      projectId,
      branchId,
      branchName,
      platform,
      runtime,
    });
    yield* runtime._tag === "Resolved"
      ? printHuman(
          `Reverting the latest update for runtime version ${describeRevertRuntime(runtime.runtimeVersions)}.`,
        )
      : Effect.void;
    return yield* republishGroup(api, previousGroup, branchId, branchName, options.message);
  });

const revertToEmbedded = (options: {
  readonly branchName: string;
  readonly platform: "ios" | "android" | "all";
  readonly environment: string;
  readonly message: string | undefined;
  readonly runtimeVersions: PlatformRuntimeVersions | undefined;
}) =>
  Effect.gen(function* () {
    const result = yield* runUpdateRollback({
      branch: options.branchName,
      platform: options.platform,
      environment: options.environment,
      message: options.message,
      commitTime: undefined,
      directiveBodyFile: undefined,
      signatureFile: undefined,
      certificateChainFile: undefined,
      privateKeyPath: undefined,
      runtimeVersions: options.runtimeVersions,
    });
    yield* printHuman(
      `Created rollback group ${result.groupId} on branch "${result.branch}" at ${result.commitTime}.`,
    );
    yield* printHuman("");
    yield* printHumanTable(
      ["Platform", "Update ID", "Runtime Version"],
      result.results.map((entry) => [entry.platform, entry.updateId, entry.runtimeVersion]),
    );
    return { type: "embedded" as const, ...result };
  });

/**
 * Non-interactive revert addressed by update group id (EAS `update:rollback
 * [GROUP_ID]` parity). The group must be the LATEST group for its
 * (branch, runtime version); the revert then republishes the group before it,
 * or falls back to a rollback-to-embedded directive when the group is the only
 * one on that runtime.
 */
const revertByGroup = (options: {
  readonly api: ApiClient;
  readonly projectId: string;
  readonly groupId: string;
  readonly platform: "ios" | "android" | "all";
  readonly environment: string;
  readonly message: string | undefined;
}) =>
  Effect.gen(function* () {
    const { api, projectId, groupId, platform, environment, message } = options;
    const group = yield* api.updates.getGroup({ params: { groupId } });
    const [sample] = group.items;
    if (!sample) {
      return yield* new UpdateCommandError({
        message: `Update group "${groupId}" not found.`,
      });
    }
    const branches = yield* drainPages((page) =>
      api.branches.list({ query: { projectId, limit: 100, page } }),
    );
    const branch = branches.find((entry) => entry.id === sample.branchId);
    if (!branch) {
      return yield* new UpdateCommandError({
        message: `Update group "${groupId}" belongs to a branch (${sample.branchId}) not in this project.`,
      });
    }
    const updates = yield* drainPages((page) =>
      api.updates.list({
        query: {
          projectId,
          branchId: [branch.id],
          runtimeVersion: sample.runtimeVersion,
          limit: 100,
          page,
          ...compact({ platform: platform === "all" ? undefined : platform }),
        },
      }),
    );
    const orderedGroups: (typeof updates)[number][] = [];
    const seen = new Set<string>();
    for (const update of updates) {
      if (!seen.has(update.groupId)) {
        seen.add(update.groupId);
        orderedGroups.push(update);
      }
    }
    const [latest, previous] = orderedGroups;
    if (latest === undefined || latest.groupId !== groupId) {
      return yield* new UpdateCommandError({
        message: `Update group "${groupId}" is not the latest update on branch "${branch.name}" for runtime version "${sample.runtimeVersion}"${
          latest === undefined ? "" : ` (the latest is "${latest.groupId}")`
        }. Only the latest update can be reverted.`,
      });
    }
    if (previous === undefined) {
      yield* printHuman(
        `No previous update group on branch "${branch.name}" for runtime version "${sample.runtimeVersion}"; publishing a rollback-to-embedded directive instead.`,
      );
      // Roll back the GROUP's runtime, not whatever the local config resolves:
      // run from another app version's checkout, the config names a runtime
      // this group never served.
      return yield* revertToEmbedded({
        branchName: branch.name,
        platform,
        environment,
        message: message ?? "Roll back to embedded",
        runtimeVersions: Object.fromEntries(
          group.items.map((item) => [item.platform, item.runtimeVersion] as const),
        ),
      });
    }
    const defaultMessage = `Roll back to "${previous.message}" (group: ${previous.groupId})`;
    return yield* republishGroup(
      api,
      previous.groupId,
      branch.id,
      branch.name,
      message ?? defaultMessage,
    );
  });

const isRevertChoice = (value: string): value is RevertChoice =>
  value === "published" || value === "embedded";

export const revertCommand = Command.make(
  "revert",
  {
    branch: Flag.String("branch").pipe(Flag.withDescription("Branch to revert"), optionalFlag),
    group: Flag.String("group").pipe(
      Flag.withDescription(
        "Update group ID to revert (non-interactive; must be the latest group for its branch + runtime version)",
      ),
      optionalFlag,
    ),
    platform: Flag.Literals("platform", ["ios", "android", "all"]).pipe(
      Flag.withDescription("Platform(s) to revert"),
      Flag.withDefault("all"),
    ),
    type: Flag.Literals("type", ["published", "embedded"]).pipe(
      Flag.withDescription("Pick revert target (skips the interactive router)"),
      optionalFlag,
    ),
    message: Flag.String("message").pipe(
      Flag.withDescription("Optional update message"),
      optionalFlag,
    ),
    "runtime-version": Flag.String("runtime-version").pipe(
      Flag.withDescription(
        "Runtime version whose latest update to revert (default: resolved from the app config, as `update publish` does; required when that fails and the branch carries several runtime versions)",
      ),
      optionalFlag,
    ),
    environment: Flag.String("environment").pipe(
      Flag.withDescription(
        "Env vars scope used to evaluate the app config (runtime version, embedded rollback)",
      ),
      Flag.withDefault("production"),
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const projectId = yield* readProjectId;
      if (args.group !== undefined && args.group.length > 0) {
        if (
          (args.branch !== undefined && args.branch.length > 0) ||
          args.type !== undefined ||
          args["runtime-version"] !== undefined
        ) {
          return yield* new UpdateCommandError({
            message:
              "--group cannot be combined with --branch, --type or --runtime-version; the branch, runtime version and revert target are derived from the group.",
          });
        }
        return yield* revertByGroup({
          api,
          projectId,
          groupId: args.group,
          platform: args.platform,
          environment: args.environment,
          message: args.message,
        });
      }
      const branchName =
        args.branch !== undefined && args.branch.length > 0
          ? args.branch
          : yield* promptBranchName(api, projectId);
      const rawChoice =
        args.type ??
        (yield* promptSelect<string>("Which type of update would you like to revert to?", [
          { value: "published", label: "Published Update (republish the previous group)" },
          {
            value: "embedded",
            label: "Embedded Update (publish rollback-to-embedded directive)",
          },
        ]));
      if (!isRevertChoice(rawChoice)) {
        return yield* new UpdateCommandError({
          message: `Invalid --type "${rawChoice}".`,
        });
      }
      const message =
        args.message ??
        (yield* promptText("Update message (optional, press enter to skip)", {
          defaultValue: "",
        }).pipe(Effect.orElseSucceed(() => "")));
      const messageOrUndefined = message.length === 0 ? undefined : message;
      const runtimeVersion = args["runtime-version"];
      if (rawChoice === "embedded") {
        return yield* revertToEmbedded({
          branchName,
          platform: args.platform,
          environment: args.environment,
          message: messageOrUndefined,
          runtimeVersions:
            runtimeVersion === undefined
              ? undefined
              : { ios: runtimeVersion, android: runtimeVersion },
        });
      }
      return yield* revertToPublished({
        api,
        projectId,
        branchName,
        platform: args.platform,
        runtimeVersion,
        environment: args.environment,
        message: messageOrUndefined,
      });
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Revert the most recent update for a runtime version on a branch — either by republishing the previous group on that runtime or by publishing a rollback-to-embedded directive",
  ),
);
