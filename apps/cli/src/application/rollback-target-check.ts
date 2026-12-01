import { Effect } from "effect";

import { drainPages } from "../lib/drain-cursor";
import { UpdateRollbackError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { InteractiveMode } from "../lib/interactive-mode";
import { promptConfirm } from "../lib/prompts";
import { printWarn } from "../lib/warning-style";
import { apiClient } from "../services/api-client";

import type { Platform } from "../lib/build-profile";

export interface RollbackTarget {
  readonly platform: Platform;
  readonly runtimeVersion: string;
}

/**
 * For each target whose runtime has no update on the branch, a warning that
 * names the runtimes the branch does serve on that platform. A rollback there
 * reaches no device that runs an update; the usual cause is a local config
 * that resolves a different runtime than the one the last publish used.
 */
const targetsWithoutUpdates = (params: {
  readonly projectId: string;
  readonly branch: string;
  readonly targets: readonly RollbackTarget[];
}) =>
  Effect.gen(function* () {
    const api = yield* apiClient;
    const branches = yield* drainPages((page) =>
      api.branches.list({ query: { projectId: params.projectId, limit: 100, page } }),
    );
    const branch = branches.find((candidate) => candidate.name === params.branch);
    const warnings = yield* Effect.forEach(
      params.targets,
      (target) =>
        Effect.gen(function* () {
          if (branch === undefined) {
            return `branch "${params.branch}" has no updates yet, so the ${target.platform} rollback for runtime version ${target.runtimeVersion} affects no device running an update.`;
          }
          const onRuntime = yield* api.updates.list({
            query: {
              projectId: params.projectId,
              branchId: [branch.id],
              platform: target.platform,
              runtimeVersion: target.runtimeVersion,
              limit: 1,
            },
          });
          if (onRuntime.items.length > 0) {
            return undefined;
          }
          const recent = yield* api.updates.list({
            query: {
              projectId: params.projectId,
              branchId: [branch.id],
              platform: target.platform,
              limit: 20,
            },
          });
          const served = [...new Set(recent.items.map((update) => update.runtimeVersion))];
          const elsewhere =
            served.length === 0
              ? `it has no ${target.platform} updates at all`
              : `its recent ${target.platform} updates are on ${served.join(", ")}`;
          return `branch "${params.branch}" has no ${target.platform} update on runtime version ${target.runtimeVersion} (${elsewhere}); devices on other runtime versions are not rolled back. Pass --runtime-version to target another one.`;
        }),
      { concurrency: 1 },
    );
    return warnings.filter((warning): warning is string => warning !== undefined);
  }).pipe(
    Effect.mapError(
      (cause) =>
        new UpdateRollbackError({
          message: `Could not check the branch's updates before rolling back: ${formatCause(cause)}`,
        }),
    ),
  );

/**
 * Warn about targets the branch has no update on; interactively, ask before
 * publishing. Non-interactive runs (scripts, CI) warn and go ahead, and the
 * warnings ride on the JSON result.
 */
export const confirmRollbackTargets = (params: {
  readonly projectId: string;
  readonly branch: string;
  readonly targets: readonly RollbackTarget[];
}) =>
  Effect.gen(function* () {
    const warnings = yield* targetsWithoutUpdates(params);
    if (warnings.length === 0) {
      return warnings;
    }
    yield* Effect.forEach(warnings, printWarn, { discard: true });
    const mode = yield* InteractiveMode;
    if (!mode.allow) {
      return warnings;
    }
    const proceed = yield* promptConfirm("Publish the rollback anyway?", { initialValue: false });
    if (!proceed) {
      return yield* new UpdateRollbackError({
        message: "Rollback cancelled; nothing was published.",
      });
    }
    return warnings;
  });
