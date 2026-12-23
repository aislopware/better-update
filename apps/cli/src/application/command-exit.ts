import { Console, Effect } from "effect";

import { activeCommandName } from "../lib/command-output";
import { makeErrorEnvelope, serializeEnvelope } from "../lib/envelope";
import { OutputMode } from "../lib/output-mode";
import { CliRuntime } from "../services/cli-runtime";

export interface ExitFailure {
  /** The failed value's `_tag`, or `"Unknown"` for the catchAll fallback. */
  readonly tag: string;
  /** Human-readable failure message. */
  readonly message: string;
  /** Optional actionable remediation hint. */
  readonly hint?: string | undefined;
  /** Optional machine-readable state left behind; the JSON envelope's `data`. */
  readonly data?: unknown;
  /** Optional lines printed last, in human mode only (JSON has `data`). */
  readonly detail?: string | undefined;
}

/**
 * Single error-emission site for every command. OutputMode-aware:
 *
 * - Human mode: print the message, then the hint and the detail when present, on
 *   stderr + set the exit code.
 * - JSON mode: print the schema-versioned ERROR envelope on stdout (so a single
 *   stdout parser reads `ok:false` from the same stream consumers read success
 *   from) + set the exit code. The human stderr line is suppressed so stdout
 *   stays a pure envelope.
 *
 * The exit code is the single source of truth, surfaced as `error.code`.
 */
export const exitWith = (
  code: number,
  failure: ExitFailure,
): Effect.Effect<void, never, CliRuntime | OutputMode> =>
  Effect.gen(function* () {
    const mode = yield* OutputMode;
    if (mode.json) {
      const command = yield* activeCommandName;
      const envelope = makeErrorEnvelope(command, {
        code,
        tag: failure.tag,
        message: failure.message,
        hint: failure.hint,
        data: failure.data,
      });
      yield* Console.log(serializeEnvelope(envelope));
    } else {
      yield* Console.error(
        [failure.message, failure.hint, failure.detail]
          .filter((line) => line !== undefined)
          .join("\n"),
      );
    }
    const runtime = yield* CliRuntime;
    yield* runtime.setExitCode(code);
  });
