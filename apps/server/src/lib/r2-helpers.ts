import { toBase64 } from "@better-update/encoding";
import { Data, Effect } from "effect";

export const toChecksumSha256Base64 = (checksums: unknown): string | null => {
  if (typeof checksums !== "object" || checksums === null) {
    return null;
  }

  const { sha256 } = checksums as { readonly sha256?: unknown };
  return sha256 instanceof Uint8Array || sha256 instanceof ArrayBuffer ? toBase64(sha256) : null;
};

/** An R2 read that failed or ran out of its time budget. */
export class R2ReadError extends Data.TaggedError("R2ReadError")<{
  readonly cause: unknown;
}> {}

// Compensate a put-then-DB-insert sequence: on error, run the compensating
// delete so no orphan object is left behind. The compensation is best-effort;
// its own errors are ignored so the caller sees the primary cause.
export const withR2Compensation = <Success, Failure, Requirements>(
  compensate: Effect.Effect<void>,
  effect: Effect.Effect<Success, Failure, Requirements>,
): Effect.Effect<Success, Failure, Requirements> =>
  effect.pipe(Effect.tapCause(() => compensate.pipe(Effect.ignore)));
