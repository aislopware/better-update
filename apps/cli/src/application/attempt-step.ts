import { Cause, Effect, Result } from "effect";

/**
 * Run a step that follows work which cannot be undone. Its failure, a crash
 * included, comes back as a value, so the command can still report what it did
 * before; an interruption (Ctrl-C) passes through.
 */
export const attemptStep = <Value, Err, Req>(
  step: Effect.Effect<Value, Err, Req>,
): Effect.Effect<Result.Result<Value, unknown>, never, Req> =>
  step.pipe(
    Effect.map((value): Result.Result<Value, unknown> => Result.succeed(value)),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed(Result.fail(Cause.squash(cause))),
    ),
  );
