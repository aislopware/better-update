import path from "node:path";

import { FileSystem, Effect, Predicate } from "effect";

import type { Conflict } from "@better-update/api";

import { isAuthError } from "../../../lib/auth-errors";
import { CredentialsJsonError } from "../../../lib/exit-codes";
import { formatCause } from "../../../lib/format-error";
import { writePrivateFile } from "../../../lib/private-file";

import type { AuthRequiredError } from "../../../lib/exit-codes";

export interface SyncRow {
  readonly type: string;
  readonly path: string;
  readonly status: string;
  readonly id: string;
}

export interface PullRow {
  readonly type: string;
  readonly path: string;
  readonly id: string;
  /** Bundle id or package the file belongs to; absent when the project names none. */
  readonly appId?: string;
  readonly distributionType?: string;
}

/** A downloaded, decrypted file that is not on disk yet. */
export interface PulledFile {
  readonly row: PullRow;
  readonly content: string | Uint8Array;
}

/** The server refuses credential reads (409) until an admin rotates the vault. */
const isRotationPending = (cause: unknown): cause is Conflict =>
  Predicate.isTagged(cause, "Conflict");

/** What a request of the pull fails with. */
export type PullError = AuthRequiredError | Conflict | CredentialsJsonError;

/**
 * For `Effect.mapError` around a request of the pull: a refused login keeps its tag to
 * offer the sign-in, and a pending vault rotation says itself what an admin must do.
 */
export const pullFailure =
  (action: string) =>
  (cause: unknown): PullError =>
    isAuthError(cause) || isRotationPending(cause)
      ? cause
      : new CredentialsJsonError({ message: `Failed to ${action}: ${formatCause(cause)}` });

const toPosix = (value: string): string => value.split(path.sep).join("/");

/**
 * `--keys-dir` as one normalized path relative to the project root, used both for the
 * files and for the .gitignore entry: git matches `./keys/` and `keys//` to nothing.
 * The project root itself and a directory outside it cannot be covered by an entry, so
 * they need `--skip-gitignore`.
 */
export const resolveKeysDir = (
  projectRoot: string,
  keysDir: string,
  skipGitignore: boolean,
): Effect.Effect<string, CredentialsJsonError> => {
  const relative = path.relative(projectRoot, path.resolve(projectRoot, keysDir));
  const normalized = toPosix(relative);
  const inside =
    normalized !== "" &&
    normalized !== ".." &&
    !normalized.startsWith("../") &&
    !path.isAbsolute(relative);
  return inside || skipGitignore
    ? Effect.succeed(normalized)
    : Effect.fail(
        new CredentialsJsonError({
          message:
            `--keys-dir "${keysDir}" is not a directory inside the project, so the project's .gitignore cannot keep the key files out of git. ` +
            "Choose a subdirectory, or pass --skip-gitignore and ignore the files yourself.",
        }),
      );
};

/** Write one pulled file; every directory it creates is private to the current user. */
export const writeArtifact = (
  projectRoot: string,
  file: PulledFile,
): Effect.Effect<void, CredentialsJsonError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const target = path.resolve(projectRoot, file.row.path);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 });
    yield* writePrivateFile(target, file.content);
  }).pipe(
    Effect.mapError(
      (cause) =>
        new CredentialsJsonError({ message: `Failed to write ${file.row.path}: ${String(cause)}` }),
    ),
  );

export const ensureGitignoreEntries = (
  projectRoot: string,
  entries: readonly string[],
): Effect.Effect<readonly string[], CredentialsJsonError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const filePath = path.join(projectRoot, ".gitignore");
    const previous = (yield* fs.exists(filePath)) ? yield* fs.readFileString(filePath) : "";
    const lines = new Set(previous.split("\n").map((line) => line.trimEnd()));
    const added = entries.filter((entry) => !lines.has(entry));
    if (added.length > 0) {
      // Appended: the last line may end in an escaped space, and the text need not be UTF-8.
      const separator = previous === "" || previous.endsWith("\n") ? "" : "\n";
      yield* fs.writeFileString(filePath, `${separator}${added.join("\n")}\n`, { flag: "a" });
    }
    return added;
  }).pipe(
    Effect.mapError(
      (cause) =>
        new CredentialsJsonError({ message: `Failed to update .gitignore: ${String(cause)}` }),
    ),
  );
