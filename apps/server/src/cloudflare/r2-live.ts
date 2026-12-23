import { Effect, Schedule } from "effect";
import { chunk } from "es-toolkit";

import { R2ReadError } from "../lib/r2-helpers";

// R2 calls at the I/O boundary (Effect.tryPromise lives in cloudflare/ and
// repositories/ only). The pure helpers around them stay in lib/r2-helpers.

// v4 replaced `Schedule.compose` with `Schedule.max`, which recurs only while
// EVERY schedule still recurs and waits the longest of their delays: at most 4
// retries, 500 ms apart (`recurs` itself has no delay).
const R2_RETRY_POLICY = Schedule.max([Schedule.spaced("500 millis"), Schedule.recurs(4)]);

export const r2Operation = <Success>(operation: () => Promise<Success>): Effect.Effect<Success> =>
  Effect.tryPromise(operation).pipe(Effect.retry(R2_RETRY_POLICY), Effect.orDie);

// R2 rejects a `delete` call with more keys than this. Miniflare accepts any
// number, so only a unit test against a strict bucket shows the limit.
const R2_MAX_DELETE_KEYS = 1000;

/** Delete any number of objects, split to R2's per-call limit (no-op on empty input). */
export const r2DeleteKeys = (bucket: R2Bucket, keys: readonly string[]): Effect.Effect<void> =>
  Effect.forEach(
    chunk(keys, R2_MAX_DELETE_KEYS),
    (batch) => r2Operation(async () => bucket.delete(batch)),
    { discard: true },
  );

// For reads that have a fallback (a bsdiff patch always has the full bundle
// behind it): one quick retry for a transient blip, and the whole read —
// retry included — capped so a slow or hung R2 call never holds the download.
// Worst case the caller moves on after R2_FALLBACK_READ_BUDGET.
const R2_FALLBACK_RETRY_POLICY = Schedule.max([Schedule.spaced("100 millis"), Schedule.recurs(1)]);
const R2_FALLBACK_READ_BUDGET = "1 second";

/**
 * Run an R2 read the caller can do without: fail with {@link R2ReadError}
 * instead of dying, after a short retry and a hard time budget, so the caller
 * can serve its fallback.
 *
 * Giving up does not stop the call: an attempt cut off by the budget may still
 * resolve later. `discardLate` receives that late value, so the caller can
 * release what it holds (an R2 object's body stream) instead of leaking it.
 */
export const r2FallibleRead = <Success>(
  operation: () => Promise<Success>,
  discardLate: (late: Success) => void = () => undefined,
): Effect.Effect<Success, R2ReadError> =>
  Effect.suspend(() => {
    const pending = operation();
    return Effect.tryPromise({
      try: async () => pending,
      catch: (cause) => new R2ReadError({ cause }),
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          pending.then(discardLate, () => undefined);
        }),
      ),
    );
  }).pipe(
    Effect.retry(R2_FALLBACK_RETRY_POLICY),
    Effect.timeoutOrElse({
      duration: R2_FALLBACK_READ_BUDGET,
      orElse: () => Effect.fail(new R2ReadError({ cause: "timeout" })),
    }),
  );
