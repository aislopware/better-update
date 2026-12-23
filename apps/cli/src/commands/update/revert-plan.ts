import { Effect } from "effect";

import type { Update } from "@better-update/api";

import { drainPages } from "../../lib/drain-cursor";
import { printHuman } from "../../lib/output";
import {
  branchHasSeveralRuntimes,
  compareWithConfig,
  describeRuntimeVersions,
  latestGroupItems,
  planRevert,
  revertActions,
  runtimeVersionsOf,
} from "../../lib/revert-target";
import { UpdateCommandError } from "./helpers";
import { executeRevert } from "./revert-execute";

import type { ConfigRuntimeResolution } from "../../application/config-runtime-versions";
import type { PlatformRuntimeVersions, RevertPlan } from "../../lib/revert-target";
import type { ApiClient } from "../../services/api-client";
import type { RollbackToEmbedded } from "./revert-execute";

type PlatformOption = "ios" | "android" | "all";

const inPlatformScope = (platform: PlatformOption) => (update: Update) =>
  platform === "all" || update.platform === platform;

/** Every update on the branch, all platforms, newest first. */
const listBranchUpdates = (api: ApiClient, projectId: string, branchId: string) =>
  drainPages((page) =>
    api.updates.list({ query: { projectId, branchId: [branchId], limit: 100, page } }),
  );

const PLATFORMS = ["ios", "android"] as const;

/** "ios runtime version 5.1.9, android runtime version 5.1.9": always names the platform. */
const describeTargets = (targets: PlatformRuntimeVersions) =>
  PLATFORMS.flatMap((platform) => {
    const value = targets[platform];
    return value === undefined ? [] : [`${platform} runtime version ${value}`];
  }).join(", ");

const mixedMessage = (plan: Extract<RevertPlan<Update>, { _tag: "Mixed" }>, subject: string) =>
  `${subject}: ${plan.withPrevious.join(", ")} has an earlier update at 100% rollout on its runtime version but ${plan.withoutPrevious.join(", ")} does not. Revert them one at a time with --platform.`;

/**
 * The runtime(s) a branch revert targets. `--runtime-version` wins. Otherwise
 * the newest group's own runtime per platform, which is what "revert the
 * latest update" means; the app config only breaks a tie: when the branch
 * carries several runtimes, the config must agree with the newest group, or
 * the command refuses and asks for `--runtime-version` rather than guess.
 */
const resolveBranchItems = <R>(params: {
  readonly inScope: readonly Update[];
  readonly branchName: string;
  readonly runtimeVersion: string | undefined;
  readonly configRuntime: Effect.Effect<ConfigRuntimeResolution, never, R>;
}) =>
  Effect.gen(function* () {
    const { inScope, branchName } = params;
    const items = latestGroupItems(inScope, params.runtimeVersion);
    if (params.runtimeVersion !== undefined || !branchHasSeveralRuntimes(inScope, items)) {
      return items;
    }
    const runtimesOnBranch = [...new Set(inScope.map((update) => update.runtimeVersion))];
    const config = yield* params.configRuntime;
    const verdict = compareWithConfig(
      items,
      config._tag === "Resolved" ? config.runtimeVersions : undefined,
    );
    if (verdict === "Agree") {
      return items;
    }
    const newest = describeRuntimeVersions(runtimeVersionsOf(items));
    return yield* new UpdateCommandError({
      message:
        verdict === "Differ" && config._tag === "Resolved"
          ? `The newest update on branch "${branchName}" is for runtime version ${newest}, but this project's app config resolves ${describeRuntimeVersions(config.runtimeVersions)}. Pass --runtime-version <version> to say which runtime's latest update to revert.`
          : `Branch "${branchName}" has updates for several runtime versions (${runtimesOnBranch.join(", ")}) and the app config could not confirm which one to revert${config._tag === "Unresolved" ? ` (${config.reason})` : ""}. Pass --runtime-version <version> (the newest update is for ${newest}), or --group <groupId>.`,
    });
  });

/**
 * `update revert --branch X --type published`. Each platform of the newest
 * group (on the chosen runtime) is undone with the update before it on its own
 * (platform, runtime) track: republished, or — when that update is a rollback
 * directive, which the server never republishes — replaced by a fresh
 * rollback-to-embedded directive.
 */
export const revertBranchToPublished = <Value, Err, R, ConfigR>(params: {
  readonly api: ApiClient;
  readonly projectId: string;
  readonly branchId: string;
  readonly branchName: string;
  readonly platform: PlatformOption;
  readonly runtimeVersion: string | undefined;
  readonly configRuntime: Effect.Effect<ConfigRuntimeResolution, never, ConfigR>;
  /** Env vars scope of an embedded rollback, repeated in the command that finishes one. */
  readonly environment: string;
  readonly message: string | undefined;
  readonly rollbackToEmbedded: RollbackToEmbedded<Value, Err, R>;
}) =>
  Effect.gen(function* () {
    const { api, branchId, branchName, runtimeVersion } = params;
    const branchUpdates = yield* listBranchUpdates(api, params.projectId, branchId);
    const inScope = branchUpdates.filter(inPlatformScope(params.platform));
    const items = yield* resolveBranchItems({
      inScope,
      branchName,
      runtimeVersion,
      configRuntime: params.configRuntime,
    });
    const plan = planRevert(inScope, items);
    const onRuntime =
      items.length === 0 ? runtimeVersion : describeRuntimeVersions(runtimeVersionsOf(items));
    if (plan._tag === "Mixed") {
      return yield* new UpdateCommandError({
        message: mixedMessage(plan, `Branch "${branchName}"`),
      });
    }
    if (plan._tag !== "Republish") {
      const forRuntime = onRuntime === undefined ? "" : ` for runtime version ${onRuntime}`;
      return yield* new UpdateCommandError({
        message: `Branch "${branchName}" does not have a previous update group${forRuntime} at 100% rollout to revert to. Use --type embedded to publish a rollback-to-embedded directive instead.`,
      });
    }
    yield* printHuman(
      `Reverting the latest update for runtime version ${describeRuntimeVersions(runtimeVersionsOf(items))}.`,
    );
    return yield* executeRevert({
      api,
      actions: revertActions(branchUpdates, plan.steps),
      steps: plan.steps,
      latest: items,
      branchId,
      branchName,
      message: params.message,
      environment: params.environment,
      rollbackToEmbedded: params.rollbackToEmbedded,
    });
  });

/**
 * `update revert --branch X --type embedded`. Publishes a rollback-to-embedded
 * directive for the platforms and runtimes of the update(s) being reverted —
 * the newest group on the chosen runtime, selected exactly like the published
 * revert — never for the runtime the local app config happens to resolve,
 * which can differ from the one the last publish used.
 */
export const revertBranchToEmbedded = <Value, Err, R, ConfigR>(params: {
  readonly api: ApiClient;
  readonly projectId: string;
  readonly branchId: string;
  readonly branchName: string;
  readonly platform: PlatformOption;
  readonly runtimeVersion: string | undefined;
  readonly configRuntime: Effect.Effect<ConfigRuntimeResolution, never, ConfigR>;
  /** Env vars scope of an embedded rollback, repeated in the command that finishes one. */
  readonly environment: string;
  readonly message: string | undefined;
  readonly rollbackToEmbedded: RollbackToEmbedded<Value, Err, R>;
}) =>
  Effect.gen(function* () {
    const { api, branchId, branchName, runtimeVersion } = params;
    const branchUpdates = yield* listBranchUpdates(api, params.projectId, branchId);
    // Directives are not "the update being reverted": anchoring on one (say a
    // directive an earlier rollback put on the wrong runtime) would aim the new
    // directive at that same runtime again.
    const inScope = branchUpdates
      .filter(inPlatformScope(params.platform))
      .filter((update) => !update.isRollback);
    const items = yield* resolveBranchItems({
      inScope,
      branchName,
      runtimeVersion,
      configRuntime: params.configRuntime,
    });
    if (items.length === 0) {
      const forRuntime =
        runtimeVersion === undefined ? "" : ` for runtime version ${runtimeVersion}`;
      return yield* new UpdateCommandError({
        message: `Branch "${branchName}" has no update${forRuntime} to revert; nothing was published. To roll back a runtime with no update on this branch, use \`better-update update rollback --branch ${branchName} --runtime-version <version>\`.`,
      });
    }
    const targets = runtimeVersionsOf(items);
    const leftOut = PLATFORMS.filter(
      (platform) =>
        targets[platform] === undefined && inScope.some((update) => update.platform === platform),
    );
    yield* printHuman(
      [
        `Rolling back to the embedded update for ${describeTargets(targets)}.`,
        ...leftOut.map(
          (platform) =>
            `${platform} is left as is: its newest update is not in the group being reverted. Revert it separately with --platform ${platform}.`,
        ),
      ].join("\n"),
    );
    return yield* executeRevert({
      api,
      actions: [{ _tag: "RollBackToEmbedded", targets }],
      steps: [],
      latest: items,
      branchId,
      branchName,
      message: params.message ?? "Rollback to embedded via better-update CLI",
      environment: params.environment,
      rollbackToEmbedded: params.rollbackToEmbedded,
    });
  });

/**
 * `update revert --group G` (EAS `update:rollback [GROUP_ID]` parity). Each of
 * the group's updates (∩ --platform) must be the newest on its own (platform,
 * runtime) track; each is undone with the update before it on that track, or
 * — when none of them has one — a rollback-to-embedded directive for exactly
 * those platforms and runtimes.
 */
export const revertGroup = <Value, Err, R>(params: {
  readonly api: ApiClient;
  readonly projectId: string;
  readonly groupId: string;
  readonly platform: PlatformOption;
  /** Env vars scope of an embedded rollback, repeated in the command that finishes one. */
  readonly environment: string;
  readonly message: string | undefined;
  readonly rollbackToEmbedded: RollbackToEmbedded<Value, Err, R>;
}) =>
  Effect.gen(function* () {
    const { api, groupId, message } = params;
    const group = yield* api.updates.getGroup({ params: { groupId } });
    const items = group.items.filter(inPlatformScope(params.platform));
    const [sample] = items;
    if (!sample) {
      return yield* new UpdateCommandError({
        message: `Update group "${groupId}" not found${params.platform === "all" ? "" : ` for platform ${params.platform}`}.`,
      });
    }
    const branches = yield* drainPages((page) =>
      api.branches.list({ query: { projectId: params.projectId, limit: 100, page } }),
    );
    const branch = branches.find((entry) => entry.id === sample.branchId);
    if (!branch) {
      return yield* new UpdateCommandError({
        message: `Update group "${groupId}" belongs to a branch (${sample.branchId}) not in this project.`,
      });
    }
    const branchUpdates = yield* listBranchUpdates(api, params.projectId, branch.id);
    const plan = planRevert(branchUpdates, items);
    if (plan._tag === "NotLatest") {
      return yield* new UpdateCommandError({
        message: `Update group "${groupId}" is not the latest update on branch "${branch.name}" for ${plan.item.platform} runtime version "${plan.item.runtimeVersion}" (the latest is "${plan.latest.groupId}"). Only the latest update can be reverted.`,
      });
    }
    if (plan._tag === "Mixed") {
      return yield* new UpdateCommandError({
        message: mixedMessage(plan, `Update group "${groupId}"`),
      });
    }
    if (plan._tag !== "Republish") {
      const targets = runtimeVersionsOf(items);
      yield* printHuman(
        `No previous update group at 100% rollout on branch "${branch.name}" for runtime version ${describeRuntimeVersions(targets)}; publishing a rollback-to-embedded directive instead.`,
      );
      return yield* executeRevert({
        api,
        actions: [{ _tag: "RollBackToEmbedded", targets }],
        steps: [],
        latest: items,
        branchId: branch.id,
        branchName: branch.name,
        message,
        environment: params.environment,
        rollbackToEmbedded: params.rollbackToEmbedded,
      });
    }
    const [first] = plan.steps;
    const defaultMessage =
      first === undefined
        ? undefined
        : `Roll back to "${first.previous.message}" (group: ${first.previous.groupId})`;
    return yield* executeRevert({
      api,
      actions: revertActions(branchUpdates, plan.steps),
      steps: plan.steps,
      latest: items,
      branchId: branch.id,
      branchName: branch.name,
      message: message ?? defaultMessage,
      environment: params.environment,
      rollbackToEmbedded: params.rollbackToEmbedded,
    });
  });
