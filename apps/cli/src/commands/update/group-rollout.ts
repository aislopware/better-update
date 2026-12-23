import { Effect, Result } from "effect";

import type { Update } from "@better-update/api";

import { isAuthError } from "../../lib/auth-errors";
import { PartialCompletionError } from "../../lib/exit-codes";
import { formatCause } from "../../lib/format-error";
import { printHuman } from "../../lib/output";

const nameUpdate = (update: Update) => `${update.platform} (${update.id})`;

/**
 * Change the rollout of every update of a group, one line each. The server
 * refuses an update devices no longer receive (409). A refusal does not stop
 * the others, which may still need stopping in an incident, but the command
 * then fails and says which updates changed and which did not.
 */
export const changeGroupRollout = <Err, Req>(params: {
  readonly groupId: string;
  readonly updates: readonly Update[];
  readonly change: (update: Update) => Effect.Effect<Update, Err, Req>;
}) =>
  Effect.gen(function* () {
    const { groupId, updates } = params;
    const outcomes = yield* Effect.forEach(
      updates,
      (update) =>
        params.change(update).pipe(
          Effect.result,
          Effect.tap((outcome) =>
            printHuman(
              `${nameUpdate(update)}: ${
                Result.isSuccess(outcome)
                  ? `changed, now at ${String(outcome.success.rolloutPercentage)}%`
                  : `refused, ${formatCause(outcome.failure)}`
              }`,
            ),
          ),
          Effect.map((outcome) => ({ update, outcome })),
        ),
      { concurrency: 1 },
    );
    const changed = outcomes.flatMap(({ update, outcome }) =>
      Result.isSuccess(outcome)
        ? [
            {
              platform: update.platform,
              updateId: update.id,
              rolloutPercentage: outcome.success.rolloutPercentage,
            },
          ]
        : [],
    );
    const failures = outcomes.flatMap(({ update, outcome }) =>
      Result.isFailure(outcome) ? [{ update, error: outcome.failure }] : [],
    );
    const [first] = failures;
    if (first === undefined) {
      return { groupId, changed, refused: [] };
    }
    // Nothing happened yet, so signing in and running again is safe.
    if (changed.length === 0 && isAuthError(first.error)) {
      return yield* Effect.fail(first.error);
    }
    const detail = `Changed ${String(changed.length)} of ${String(updates.length)} update(s) in group ${groupId}. Not changed: ${failures.map(({ update }) => nameUpdate(update)).join(", ")}.`;
    return yield* new PartialCompletionError({
      message: `${formatCause(first.error)}\n${detail}`,
      failure: first.error,
      data: {
        groupId,
        changed,
        refused: failures.map(({ update, error }) => ({
          platform: update.platform,
          updateId: update.id,
          message: formatCause(error),
        })),
      },
      detail,
    });
  });
