import process from "node:process";

import { Effect } from "effect";

import { drainPages } from "../lib/drain-cursor";
import { UpdateRollbackError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { InteractiveMode } from "../lib/interactive-mode";
import { promptConfirm } from "../lib/prompts";
import { printWarn } from "../lib/warning-style";
import { apiClient } from "../services/api-client";

import type { Platform } from "../lib/build-profile";

// Rows read per check: enough to see past a run of directives on one runtime.
const RECENT = 20;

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
          // A directive already on this runtime (an earlier rollback, maybe
          // aimed here by mistake) is not an update a device runs.
          const onRuntime = yield* api.updates.list({
            query: {
              projectId: params.projectId,
              branchId: [branch.id],
              platform: target.platform,
              runtimeVersion: target.runtimeVersion,
              limit: RECENT,
            },
          });
          if (onRuntime.items.some((update) => !update.isRollback)) {
            return undefined;
          }
          const recent = yield* api.updates.list({
            query: {
              projectId: params.projectId,
              branchId: [branch.id],
              platform: target.platform,
              limit: RECENT,
            },
          });
          const served = [
            ...new Set(
              recent.items
                .filter((update) => !update.isRollback)
                .map((update) => update.runtimeVersion),
            ),
          ];
          return served.length === 0
            ? `branch "${params.branch}" has no ${target.platform} updates, so the ${target.platform} rollback for runtime version ${target.runtimeVersion} affects no device running an update. Pass --platform to roll back only the platforms it serves.`
            : `branch "${params.branch}" has no ${target.platform} update on runtime version ${target.runtimeVersion} (its recent ${target.platform} updates are on ${served.join(", ")}); devices on other runtime versions are not rolled back. Pass --runtime-version to target another one.`;
        }),
      { concurrency: 1 },
    );
    return {
      branchId: branch?.id,
      warnings: warnings.filter((warning): warning is string => warning !== undefined),
      ask: true,
    };
  }).pipe(
    // Advisory only: a failed check must never block (or prompt on) an
    // emergency rollback.
    Effect.catch((error) =>
      Effect.succeed({
        branchId: undefined,
        warnings: [
          `could not check the branch's updates before rolling back (${formatCause(error)}); publishing without the check.`,
        ],
        ask: false,
      }),
    ),
  );

/**
 * Warn about targets the branch has no update on; interactively, ask before
 * publishing. Non-interactive runs (scripts, CI) warn and go ahead, and the
 * warnings ride on the JSON result. Also returns the branch's id when it was
 * found, so the directive goes to the branch that was checked.
 */
export const confirmRollbackTargets = (params: {
  readonly projectId: string;
  readonly branch: string;
  readonly targets: readonly RollbackTarget[];
}) =>
  Effect.gen(function* () {
    const { branchId, warnings, ask } = yield* targetsWithoutUpdates(params);
    if (warnings.length === 0) {
      return { branchId, warnings };
    }
    yield* Effect.forEach(warnings, printWarn, { discard: true });
    const mode = yield* InteractiveMode;
    // No TTY (cron, a Makefile without CI set): nobody can answer, so go ahead
    // as a non-interactive run would rather than wait on a prompt.
    if (!ask || !mode.allow || !process.stdin.isTTY) {
      return { branchId, warnings };
    }
    const proceed = yield* promptConfirm("Publish the rollback anyway?", { initialValue: false });
    if (!proceed) {
      return yield* new UpdateRollbackError({
        message: "Rollback cancelled; nothing was published.",
      });
    }
    return { branchId, warnings };
  });
