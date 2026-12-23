import { Console, Effect, Predicate } from "effect";
import { ChildProcess } from "effect/process";

import type { ChildProcessSpawner } from "effect/process";

import { runTextOrFail } from "./child-process";
import { DirtyRepoError } from "./exit-codes";
import { InteractiveMode } from "./interactive-mode";
import { promptConfirm } from "./prompts";

import type { InteractiveProhibitedError } from "./exit-codes";
import type { PromptServices } from "./prompts";

const MAX_FILES_SHOWN = 10;

/**
 * What `git status` lists. Nothing without git or outside a repository; any other
 * failure of git (a checkout of another user, a damaged index) says nothing about
 * the tree, so it must not pass for a clean one.
 */
const readPorcelain = (
  projectRoot: string,
  label: string,
): Effect.Effect<readonly string[], DirtyRepoError, ChildProcessSpawner.ChildProcessSpawner> =>
  ChildProcess.make("git", ["status", "--porcelain"], {
    cwd: projectRoot,
    // git translates its messages, and one is read below.
    env: { LC_ALL: "C" },
    extendEnv: true,
  }).pipe(
    runTextOrFail,
    Effect.map((output) =>
      output
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    ),
    Effect.catch((error) =>
      Predicate.isTagged(error, "CommandExitError") &&
      !error.message.includes("not a git repository")
        ? Effect.fail(
            new DirtyRepoError({
              message: `Refusing to ${label}: git could not tell whether the working tree is clean (${error.message}). Fix that or pass --allow-dirty.`,
            }),
          )
        : Effect.succeed<readonly string[]>([]),
    ),
  );

export interface EnsureRepoCleanOptions {
  readonly projectRoot: string;
  readonly allowDirty: boolean;
  /** Label inserted into messages (e.g. "build", "update publish"). */
  readonly label: string;
}

/**
 * Refuse to proceed when the working tree has uncommitted changes. Skipped when
 * `allowDirty` is true. In interactive mode, prompts the user to confirm; in
 * non-interactive mode, fails with `DirtyRepoError`.
 */
export const ensureRepoClean = ({
  projectRoot,
  allowDirty,
  label,
}: EnsureRepoCleanOptions): Effect.Effect<
  void,
  DirtyRepoError | InteractiveProhibitedError,
  ChildProcessSpawner.ChildProcessSpawner | PromptServices
> =>
  Effect.gen(function* () {
    if (allowDirty) {
      return;
    }
    const dirty = yield* readPorcelain(projectRoot, label);
    if (dirty.length === 0) {
      return;
    }

    const preview = dirty.slice(0, MAX_FILES_SHOWN).join("\n  ");
    const overflow =
      dirty.length > MAX_FILES_SHOWN
        ? `\n  ... and ${String(dirty.length - MAX_FILES_SHOWN)} more`
        : "";
    yield* Console.error(
      `Uncommitted changes (${String(dirty.length)} file(s)):\n  ${preview}${overflow}`,
    );

    const mode = yield* InteractiveMode;
    if (!mode.allow) {
      return yield* new DirtyRepoError({
        message: `Refusing to ${label} with a dirty working tree. Commit your changes or pass --allow-dirty.`,
      });
    }
    const ok = yield* promptConfirm(`Continue ${label} with uncommitted changes?`, {
      initialValue: false,
    });
    if (!ok) {
      return yield* new DirtyRepoError({
        message: `${label} cancelled by user.`,
      });
    }
  });
