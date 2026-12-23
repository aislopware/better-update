import { Effect } from "effect";

/**
 * `Effect.tryPromise` whose interruption also waits for the work to end, after
 * asking it to through the signal. For work that writes into a scoped directory:
 * what is still running when the scope removes that directory would recreate it.
 */
export const abortableWork = <Value, Err>(params: {
  readonly run: (signal: AbortSignal) => Promise<Value>;
  readonly catch: (cause: unknown) => Err;
}): Effect.Effect<Value, Err> =>
  Effect.callback((resume) => {
    const controller = new AbortController();
    const settled = params.run(controller.signal).then(
      (value) => {
        resume(Effect.succeed(value));
      },
      (error: unknown) => {
        resume(Effect.fail(params.catch(error)));
      },
    );
    return Effect.promise(async () => {
      controller.abort();
      await settled;
    });
  });
