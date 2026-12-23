import { Cause, Console, Effect, Ref } from "effect";

import type { PartialCompletionError } from "./exit-codes";

/**
 * Run `items` one at a time, stopping at the first failure, for commands whose
 * steps each put something live on the server (publish one platform, republish
 * one update). A step reports what it made live through `markLive` THE MOMENT
 * it exists server-side — not when the step ends — so work that fails after
 * that point (a post-create upload, a crash) still counts as live.
 *
 * - A failure or defect with nothing live yet passes through untouched.
 * - Once something is live it becomes `onPartial(...)`: a
 *   `PartialCompletionError` that keeps the original failure's tag and exit
 *   code, and is never auto-login-retried (the retry would repeat live work).
 * - On interruption (Ctrl-C) with something live, `describeLive` is printed to
 *   stderr before the interrupt propagates, since no error envelope follows.
 */
export const runInOrder = <Item, Live, Result, Err, Req>(params: {
  readonly items: readonly Item[];
  readonly runOne: (
    item: Item,
    markLive: (live: Live) => Effect.Effect<void>,
  ) => Effect.Effect<Result, Err, Req>;
  readonly onPartial: (failure: {
    readonly live: readonly Live[];
    readonly failedItem: Item;
    readonly error: unknown;
  }) => PartialCompletionError;
  readonly describeLive: (live: readonly Live[]) => string;
}): Effect.Effect<readonly Result[], Err | PartialCompletionError, Req> =>
  Effect.gen(function* () {
    const liveRef = yield* Ref.make<readonly Live[]>([]);
    const markLive = (live: Live) => Ref.update(liveRef, (entries) => [...entries, live]);
    return yield* Effect.forEach(
      params.items,
      (item) =>
        params.runOne(item, markLive).pipe(
          Effect.catchCause((cause): Effect.Effect<never, Err | PartialCompletionError> =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Ref.get(liveRef).pipe(
                  Effect.flatMap((live): Effect.Effect<never, Err | PartialCompletionError> =>
                    live.length === 0
                      ? Effect.failCause(cause)
                      : Effect.fail(
                          params.onPartial({
                            live,
                            failedItem: item,
                            error: Cause.squash(cause),
                          }),
                        ),
                  ),
                ),
          ),
        ),
      { concurrency: 1 },
    ).pipe(
      Effect.onInterrupt(() =>
        Ref.get(liveRef).pipe(
          Effect.flatMap((live) =>
            live.length === 0 ? Effect.void : Console.error(params.describeLive(live)),
          ),
        ),
      ),
    );
  });

/**
 * Wrap the one request that puts `what` live. On an interruption (Ctrl-C) while
 * it is in flight, the server may have applied it already: nothing is marked live
 * yet and no error follows, so say it here.
 */
export const noteIfInterrupted =
  (what: string) =>
  <Value, Err, Req>(request: Effect.Effect<Value, Err, Req>): Effect.Effect<Value, Err, Req> =>
    Effect.onInterrupt(request, () =>
      Console.error(
        `Interrupted before the server confirmed it: ${what} may already be live. Check with \`better-update update list\`.`,
      ),
    );
