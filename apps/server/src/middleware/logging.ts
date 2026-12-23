import { Cause, Effect, Logger } from "effect";

/** Structured JSON logger layer for Effect runtime — replaces default text logger */
// v4 splits the v3 `Logger.json` layer into a logger value (`consoleJson`) and
// the `Logger.layer` constructor that installs it in place of the default.
export const JsonLoggerLayer = Logger.layer([Logger.consoleJson]);

/** Structured JSON log for imperative shell (non-Effect) code */
export const structuredLog = (
  level: "info" | "warn" | "error",
  message: string,
  data?: Record<string, unknown>,
): void => {
  const json = JSON.stringify({
    timestamp: new Date().toISOString(),
    logLevel: level.toUpperCase(),
    message,
    ...data,
  });
  if (level === "error") {
    // eslint-disable-next-line no-console -- structured log sink for Workers Logpush
    console.error(json);
  } else if (level === "warn") {
    // eslint-disable-next-line no-console -- structured log sink for Workers Logpush
    console.warn(json);
  } else {
    // eslint-disable-next-line no-console -- structured log sink for Workers Logpush
    console.log(json);
  }
};

/**
 * For a step that follows a change already made: its failure, defects included,
 * must not fail the caller, so it is logged instead and the step yields
 * `undefined`. The log line is then the only trace. An interruption stays one.
 */
export const orLogFailure =
  (message: string, data: Record<string, unknown>) =>
  <Value, Err, Req>(
    effect: Effect.Effect<Value, Err, Req>,
  ): Effect.Effect<Value | undefined, never, Req> =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.sync(() => {
              structuredLog("error", message, { ...data, cause: Cause.pretty(cause) });
              return undefined;
            }),
      ),
    );
