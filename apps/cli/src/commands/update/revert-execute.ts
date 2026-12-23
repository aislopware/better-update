import { compact } from "@better-update/type-guards";
import { Effect } from "effect";

import type { Update } from "@better-update/api";

import { PartialCompletionError } from "../../lib/exit-codes";
import { formatCause } from "../../lib/format-error";
import { printHuman, printHumanTable } from "../../lib/output";
import { describeRuntimeVersions, midRollout, signedSteps } from "../../lib/revert-target";
import { noteIfInterrupted, runInOrder } from "../../lib/run-in-order";
import { UpdateCommandError } from "./helpers";

import type { Platform } from "../../lib/build-profile";
import type { PlatformRuntimeVersions, RevertAction, RevertStep } from "../../lib/revert-target";
import type { ApiClient } from "../../services/api-client";

/** An update a revert put live. */
export interface RevertedRef {
  readonly platform: Platform;
  readonly updateId: string;
  readonly groupId: string;
}

/** Publishes rollback-to-embedded directives; reports each one as it is created. */
export type RollbackToEmbedded<Value, Err, R> = (options: {
  readonly branchId: string;
  readonly branchName: string;
  readonly targets: PlatformRuntimeVersions;
  readonly environment: string;
  readonly message: string;
  readonly onCreated: (created: RevertedRef) => Effect.Effect<void>;
}) => Effect.Effect<Value, Err, R>;

const liveLines = (live: readonly RevertedRef[]) =>
  live.map((entry) => `  ${entry.platform}: ${entry.updateId} (group ${entry.groupId})`);

const remainingPlatforms = (latest: readonly Update[], live: readonly RevertedRef[]) =>
  latest
    .map((update) => update.platform)
    .filter((platform) => !live.some((entry) => entry.platform === platform));

/** How a partial revert tells the operator to finish the platforms it left. */
interface FinishHint {
  readonly rerun: string;
  readonly finish: (platform: Platform) => string;
}

/**
 * A revert made only of rollback-to-embedded directives finishes with
 * `update rollback` on the same runtime: re-running a branch revert would
 * re-plan the remaining platform and could republish its previous update.
 */
const finishHint = (params: {
  readonly actions: readonly RevertAction<Update>[];
  readonly latest: readonly Update[];
  readonly branchName: string;
  readonly environment: string;
}): FinishHint => {
  const { actions, latest, branchName, environment } = params;
  const directives = actions.flatMap((action) =>
    action._tag === "RollBackToEmbedded" ? [action.targets] : [],
  );
  if (directives.length === actions.length) {
    const targets: PlatformRuntimeVersions = Object.fromEntries(
      directives.flatMap((directive) => Object.entries(directive)),
    );
    return {
      rerun:
        "Do not re-run this revert as-is: it would plan again from the branch's updates rather than finish the directives above.",
      finish: (platform) =>
        `better-update update rollback --branch "${branchName}" --platform ${platform} --runtime-version "${targets[platform] ?? "<version>"}" --environment "${environment}"`,
    };
  }
  const [first] = latest;
  return {
    rerun:
      "Do not re-run this revert as-is: the update(s) above are now the newest on their runtime version, so a second run would revert them and put back the update you are undoing.",
    finish: (platform) =>
      `better-update update revert --group ${first?.groupId ?? "<groupId>"} --platform ${platform} --environment "${environment}"`,
  };
};

/** What went live, why not to re-run, and how to finish the rest. */
const partialReport = (
  heading: string,
  latest: readonly Update[],
  live: readonly RevertedRef[],
  hint: FinishHint,
) => {
  const remaining = remainingPlatforms(latest, live);
  return {
    remaining,
    detail: [
      `${heading} Already live:`,
      ...liveLines(live),
      hint.rerun,
      ...remaining.map((platform) => `Finish ${platform} with: ${hint.finish(platform)}`),
    ].join("\n"),
  };
};

const describeAction = (action: RevertAction<Update>, branchName: string) => {
  if (action._tag === "RepublishGroup") {
    return `Republishing previous group ${action.groupId} onto branch "${branchName}".`;
  }
  if (action._tag === "RepublishUpdate") {
    return `Republishing previous update ${action.update.id} (${action.update.platform}, group ${action.update.groupId}) onto branch "${branchName}".`;
  }
  return `Publishing a rollback-to-embedded directive on branch "${branchName}" for runtime version ${describeRuntimeVersions(action.targets)}.`;
};

const signedMessage = (previous: Update) =>
  previous.isRollback
    ? `the update before on ${previous.platform} is a code-signed rollback directive (publish a signed one with \`better-update update rollback --branch <branch> --platform ${previous.platform} --private-key-path <pem>\`)`
    : `update ${previous.id} (${previous.platform}) is code-signed or carries a precomputed manifest (re-publish its commit with \`better-update update publish --private-key-path <pem>\`, or promote it with a signed manifest via \`better-update update promote ${previous.id} --channel <channel> --manifest-body-file <file> --signature-file <file> --certificate-chain-file <file>\`)`;

/** Refuse, before any server call, a revert that could stop half-way or cannot be signed. */
const refuseUnsafe = (latest: readonly Update[], steps: readonly RevertStep<Update>[]) =>
  Effect.gen(function* () {
    const active = midRollout(latest);
    if (active.length > 0) {
      const which = active
        .map(
          (update) =>
            `${update.id} (${update.platform}, runtime version ${update.runtimeVersion}, at ${String(update.rolloutPercentage)}%)`,
        )
        .join(", ");
      return yield* new UpdateCommandError({
        message: `Cannot revert while an update is mid-rollout: ${which}. Nothing was published. End the rollout first with \`better-update update rollout revert <updateId>\` (or \`update rollout complete <updateId>\`), then revert.`,
      });
    }
    const signed = signedSteps(steps);
    if (signed.length > 0) {
      return yield* new UpdateCommandError({
        message: `\`update revert\` cannot re-sign updates, and nothing was published: ${signed
          .map((step) => signedMessage(step.previous))
          .join("; ")}.`,
      });
    }
    return undefined;
  });

/**
 * Carry out a revert. First refuse when any update being reverted is
 * mid-rollout or a previous update needs re-signing. Then run the server calls
 * one at a time. A call that fails after an earlier one went live keeps its
 * own error tag and exit code, lists the live updates (`data.published`),
 * tells the operator not to re-run as-is, and is never auto-login-retried.
 */
export const executeRevert = <Value, Err, R>(params: {
  readonly api: ApiClient;
  readonly actions: readonly RevertAction<Update>[];
  readonly steps: readonly RevertStep<Update>[];
  /** The updates being undone (one group's, in scope). */
  readonly latest: readonly Update[];
  readonly branchId: string;
  readonly branchName: string;
  readonly environment: string;
  readonly message: string | undefined;
  readonly rollbackToEmbedded: RollbackToEmbedded<Value, Err, R>;
}) =>
  Effect.gen(function* () {
    const { api, branchId, branchName, environment, message, latest } = params;
    yield* refuseUnsafe(latest, params.steps);
    const hint = finishHint(params);
    const republish = (action: Exclude<RevertAction<Update>, { _tag: "RollBackToEmbedded" }>) =>
      api.updates
        .republish({
          payload: {
            ...(action._tag === "RepublishGroup"
              ? { sourceGroupId: action.groupId }
              : { sourceUpdateId: action.update.id }),
            destinationBranchId: branchId,
            ...compact({ message }),
          },
        })
        .pipe(noteIfInterrupted(`the update(s) republished onto branch "${branchName}"`));
    type Done =
      | { readonly _tag: "Republished"; readonly updates: readonly Update[] }
      | { readonly _tag: "Embedded"; readonly value: Value };
    const runAction = (
      action: RevertAction<Update>,
      markLive: (live: RevertedRef) => Effect.Effect<void>,
    ): Effect.Effect<Done, Err | Effect.Error<ReturnType<typeof republish>>, R> =>
      action._tag === "RollBackToEmbedded"
        ? params
            .rollbackToEmbedded({
              branchId,
              branchName,
              targets: action.targets,
              environment,
              message: message ?? "Roll back to embedded",
              onCreated: markLive,
            })
            .pipe(Effect.map((value) => ({ _tag: "Embedded" as const, value })))
        : republish(action).pipe(
            Effect.tap((result) =>
              Effect.forEach(
                result.updates,
                (update) =>
                  markLive({
                    platform: update.platform,
                    updateId: update.id,
                    groupId: update.groupId,
                  }),
                { discard: true },
              ),
            ),
            Effect.map((result) => ({ _tag: "Republished" as const, updates: result.updates })),
          );
    const results = yield* runInOrder({
      items: params.actions,
      runOne: (action, markLive: (live: RevertedRef) => Effect.Effect<void>) =>
        printHuman(describeAction(action, branchName)).pipe(
          Effect.andThen(runAction(action, markLive)),
        ),
      onPartial: ({ live, error }) => {
        const report = partialReport("Revert stopped part way.", latest, live, hint);
        return new PartialCompletionError({
          message: `${formatCause(error)}\n${report.detail}`,
          failure: error,
          data: { published: live, remainingPlatforms: report.remaining },
          detail: report.detail,
        });
      },
      describeLive: (live) => partialReport("Revert interrupted.", latest, live, hint).detail,
    });
    const updates = results.flatMap((result) =>
      result._tag === "Republished" ? result.updates : [],
    );
    const embedded = results.flatMap((result) =>
      result._tag === "Embedded" ? [result.value] : [],
    );
    const [rollback] = embedded;
    if (updates.length === 0 && rollback !== undefined) {
      return rollback;
    }
    yield* printHuman(`Republished ${String(updates.length)} update(s).`);
    yield* printHumanTable(
      ["ID", "Platform", "Runtime version", "Group ID"],
      updates.map((update) => [update.id, update.platform, update.runtimeVersion, update.groupId]),
    );
    return { type: "published" as const, updates, ...compact({ rollback }) };
  });
