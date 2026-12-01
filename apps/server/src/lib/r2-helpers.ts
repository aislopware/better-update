import { toBase64 } from "@better-update/encoding";
import { Data, Effect, Schedule } from "effect";

export const toChecksumSha256Base64 = (checksums: unknown): string | null => {
  if (typeof checksums !== "object" || checksums === null) {
    return null;
  }

  const { sha256 } = checksums as { readonly sha256?: unknown };
  return sha256 instanceof Uint8Array || sha256 instanceof ArrayBuffer ? toBase64(sha256) : null;
};

// v4 replaced `Schedule.compose` with `Schedule.max`, which recurs only while
// EVERY schedule still recurs and waits the longest of their delays: at most 4
// retries, 500 ms apart (`recurs` itself has no delay).
const R2_RETRY_POLICY = Schedule.max([Schedule.spaced("500 millis"), Schedule.recurs(4)]);

export const r2Operation = <Success>(operation: () => Promise<Success>): Effect.Effect<Success> =>
  Effect.tryPromise(operation).pipe(Effect.retry(R2_RETRY_POLICY), Effect.orDie);

/** An R2 read that failed or ran out of its time budget. */
export class R2ReadError extends Data.TaggedError("R2ReadError")<{
  readonly cause: unknown;
}> {}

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
 */
export const r2FallibleRead = <Success>(
  operation: () => Promise<Success>,
): Effect.Effect<Success, R2ReadError> =>
  Effect.tryPromise({ try: operation, catch: (cause) => new R2ReadError({ cause }) }).pipe(
    Effect.retry(R2_FALLBACK_RETRY_POLICY),
    Effect.timeoutOrElse({
      duration: R2_FALLBACK_READ_BUDGET,
      orElse: () => Effect.fail(new R2ReadError({ cause: "timeout" })),
    }),
  );

// Compensate a put-then-DB-insert sequence: on error, run the compensating
// delete so no orphan object is left behind. The compensation is best-effort;
// its own errors are ignored so the caller sees the primary cause.
export const withR2Compensation = <Success, Failure, Requirements>(
  compensate: Effect.Effect<void>,
  effect: Effect.Effect<Success, Failure, Requirements>,
): Effect.Effect<Success, Failure, Requirements> =>
  effect.pipe(Effect.tapCause(() => compensate.pipe(Effect.ignore)));
