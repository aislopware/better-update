import { Cause, Console, Effect } from "effect";

import { messageOf } from "./apple-asc-connect";
import { writePrivateFile } from "./private-file";

export interface RescueFile {
  readonly path: string;
  readonly content: string | Uint8Array;
}

export interface RescueOptions<RescueError> {
  /** What now exists on Apple, e.g. `APNs key ABC123DEFG`. */
  readonly created: string;
  /** Everything needed to store it later; a password gets a file of its own. */
  readonly files: readonly RescueFile[];
  /** The command that stores those files in the vault. */
  readonly reimport: string;
  readonly toError: (message: string) => RescueError;
}

/**
 * Run the step that stores a private key Apple has just issued and will never
 * hand out again. When it fails, crashes or is cancelled, write the key next to
 * the user in files only they can read and say how to store it. The message
 * ends up in CI logs, so it names the files and never their content.
 */
export const rescueUnstoredKey = <Value, Err, Req, RescueError>(
  store: Effect.Effect<Value, Err, Req>,
  options: RescueOptions<RescueError>,
) => {
  const save = Effect.forEach(options.files, (file) => writePrivateFile(file.path, file.content), {
    discard: true,
  }).pipe(
    Effect.as(
      `The private key was saved to ${options.files.map((file) => file.path).join(" and ")}, readable only by you. Store it with \`${options.reimport}\`, then delete what was saved.`,
    ),
    Effect.orElseSucceed(
      () =>
        "The private key could not be saved to the current directory either, so it is lost: revoke it on Apple and create a new one.",
    ),
  );
  return store.pipe(
    // Ctrl-C and crashes: they pass through as they are, so only print.
    Effect.onError((cause) =>
      Cause.hasFails(cause)
        ? Effect.void
        : save.pipe(
            Effect.flatMap((saved) =>
              Console.error(`Created ${options.created} on Apple but did not store it. ${saved}`),
            ),
          ),
    ),
    Effect.catch((error) =>
      save.pipe(
        Effect.flatMap((saved) =>
          Effect.fail(
            options.toError(
              `Created ${options.created} on Apple but failed to store it (${messageOf(error)}). ${saved}`,
            ),
          ),
        ),
      ),
    ),
  );
};
