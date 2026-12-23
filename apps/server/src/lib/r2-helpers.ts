import { toBase64 } from "@better-update/encoding";
import { Data } from "effect";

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
