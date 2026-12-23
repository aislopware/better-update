import { Effect } from "effect";

import { cloudflareEnv, D1SessionTag, makeD1Session } from "../cloudflare/context";
import { CredentialArtifacts } from "../cloudflare/credential-artifacts";

import type { NotFound } from "../errors";

// A credential is a row and an encrypted file in object storage that only its
// row names. The file is written first and deleted first, so a failure between
// the two leaves no file without a row: nothing could find it to delete it.

/** Delete a file no row names any more. Best effort: a failure is logged with its key. */
export const discardFile = (r2Key: string) =>
  CredentialArtifacts.use((artifacts) => artifacts.delete(r2Key)).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("Could not delete a credential file that no row names", { r2Key }, cause),
    ),
  );

/** Whether a row names the file. Asks the primary: the failed session may be behind it. */
const isNamed = (
  r2Key: string,
  findStored: Effect.Effect<{ readonly r2Key: string } | null, NotFound>,
) =>
  Effect.gen(function* () {
    const session = makeD1Session(yield* cloudflareEnv);
    const stored = yield* findStored.pipe(
      Effect.catchTag("NotFound", () => Effect.succeed(null)),
      Effect.provideService(D1SessionTag, session),
    );
    return stored?.r2Key === r2Key;
  });

/**
 * Store the row of a credential whose file is already written, and delete the
 * file when no row came to name it. A refused write stored nothing. Any other
 * failure may be a lost answer to a write that did succeed, so the file goes
 * only when `findStored`, the row the write would have made, shows it did not.
 * When it did, `replacedR2Key`, the file that row named before, goes instead.
 */
export const storeCredentialRow = <Success, Failure, Requirements>(params: {
  readonly r2Key: string;
  readonly replacedR2Key?: string | undefined;
  readonly write: Effect.Effect<Success, Failure, Requirements>;
  readonly findStored: Effect.Effect<{ readonly r2Key: string } | null, NotFound>;
}) => {
  const { r2Key } = params;
  return params.write.pipe(
    Effect.tapError(() => discardFile(r2Key)),
    Effect.tapDefect(() =>
      isNamed(r2Key, params.findStored).pipe(
        Effect.map((named) => (named ? params.replacedR2Key : r2Key)),
        Effect.flatMap((unused) => (unused === undefined ? Effect.void : discardFile(unused))),
        Effect.catchCause((cause) =>
          Effect.logError("Kept a credential file that may have no row", { r2Key }, cause),
        ),
      ),
    ),
  );
};

/** Delete a credential: the file, then the row, which is what a retry finds it by. */
export const deleteCredential = <Requirements>(params: {
  readonly r2Key: string;
  readonly deleteRow: Effect.Effect<{ readonly r2Key: string | null }, never, Requirements>;
}) =>
  Effect.gen(function* () {
    const artifacts = yield* CredentialArtifacts;
    yield* artifacts.delete(params.r2Key);
    const deleted = yield* params.deleteRow;
    // An upload can have replaced the file since the row was read.
    if (deleted.r2Key !== null && deleted.r2Key !== params.r2Key) {
      yield* discardFile(deleted.r2Key);
    }
  });
