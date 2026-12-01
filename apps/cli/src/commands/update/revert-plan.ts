import { compact } from "@better-update/type-guards";
import { Effect } from "effect";

import type { Update } from "@better-update/api";

import { drainPages } from "../../lib/drain-cursor";
import { printHuman, printHumanTable } from "../../lib/output";
import {
  branchHasSeveralRuntimes,
  compareWithConfig,
  describeRuntimeVersions,
  latestGroupItems,
  planRevert,
  republishSources,
  runtimeVersionsOf,
} from "../../lib/revert-target";
import { UpdateCommandError } from "./helpers";

import type { ConfigRuntimeResolution } from "../../application/config-runtime-versions";
import type { PlatformRuntimeVersions, RevertPlan, RevertStep } from "../../lib/revert-target";
import type { ApiClient } from "../../services/api-client";

type PlatformOption = "ios" | "android" | "all";

const inPlatformScope = (platform: PlatformOption) => (update: Update) =>
  platform === "all" || update.platform === platform;

/** Every update on the branch, all platforms, newest first. */
const listBranchUpdates = (api: ApiClient, projectId: string, branchId: string) =>
  drainPages((page) =>
    api.updates.list({ query: { projectId, branchId: [branchId], limit: 100, page } }),
  );

/**
 * Republish the planned previous updates onto the branch: the whole previous
 * group when the plan is exactly that group, else each update on its own.
 */
const republishSteps = (params: {
  readonly api: ApiClient;
  readonly branchUpdates: readonly Update[];
  readonly steps: readonly RevertStep<Update>[];
  readonly branchId: string;
  readonly branchName: string;
  readonly message: string | undefined;
}) =>
  Effect.gen(function* () {
    const { api, branchId, branchName, message } = params;
    const source = republishSources(params.branchUpdates, params.steps);
    yield* printHuman(
      source._tag === "Group"
        ? `Republishing previous group ${source.groupId} onto branch "${branchName}".`
        : `Republishing previous update(s) ${source.updates
            .map((update) => `${update.id} (${update.platform}, group ${update.groupId})`)
            .join(", ")} onto branch "${branchName}".`,
    );
    const payloads =
      source._tag === "Group"
        ? [{ sourceGroupId: source.groupId }]
        : source.updates.map((update) => ({ sourceUpdateId: update.id }));
    const results = yield* Effect.forEach(
      payloads,
      (payload) =>
        api.updates.republish({
          payload: { ...payload, destinationBranchId: branchId, ...compact({ message }) },
        }),
      { concurrency: 1 },
    );
    const updates = results.flatMap((result) => result.updates);
    yield* printHuman(`Republished ${String(updates.length)} update(s).`);
    yield* printHumanTable(
      ["ID", "Platform", "Runtime version", "Group ID"],
      updates.map((update) => [update.id, update.platform, update.runtimeVersion, update.groupId]),
    );
    return { type: "published" as const, updates };
  });

const mixedMessage = (plan: Extract<RevertPlan<Update>, { _tag: "Mixed" }>, subject: string) =>
  `${subject}: ${plan.withPrevious.join(", ")} has an earlier update on its runtime version but ${plan.withoutPrevious.join(", ")} does not. Revert them one at a time with --platform.`;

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

/** `update revert --branch X --type published`. */
export const revertBranchToPublished = <R>(params: {
  readonly api: ApiClient;
  readonly projectId: string;
  readonly branchId: string;
  readonly branchName: string;
  readonly platform: PlatformOption;
  readonly runtimeVersion: string | undefined;
  readonly configRuntime: Effect.Effect<ConfigRuntimeResolution, never, R>;
  readonly message: string | undefined;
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
        message: `Branch "${branchName}" does not have a previous update group${forRuntime} to revert to. Use --type embedded to publish a rollback-to-embedded directive instead.`,
      });
    }
    yield* printHuman(
      `Reverting the latest update for runtime version ${describeRuntimeVersions(runtimeVersionsOf(items))}.`,
    );
    return yield* republishSteps({
      api,
      branchUpdates,
      steps: plan.steps,
      branchId,
      branchName,
      message: params.message,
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
  readonly message: string | undefined;
  readonly rollbackToEmbedded: (options: {
    readonly branchName: string;
    readonly targets: PlatformRuntimeVersions;
    readonly message: string;
  }) => Effect.Effect<Value, Err, R>;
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
        `No previous update group on branch "${branch.name}" for runtime version ${describeRuntimeVersions(targets)}; publishing a rollback-to-embedded directive instead.`,
      );
      return yield* params.rollbackToEmbedded({
        branchName: branch.name,
        targets,
        message: message ?? "Roll back to embedded",
      });
    }
    const [first] = plan.steps;
    const defaultMessage =
      first === undefined
        ? undefined
        : `Roll back to "${first.previous.message}" (group: ${first.previous.groupId})`;
    return yield* republishSteps({
      api,
      branchUpdates,
      steps: plan.steps,
      branchId: branch.id,
      branchName: branch.name,
      message: message ?? defaultMessage,
    });
  });
