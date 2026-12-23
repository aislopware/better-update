import { Effect } from "effect";

import { CliRuntime } from "../services/cli-runtime";

/** What points git at a repository other than the one in its working directory. */
const REPOSITORY_VARIABLES: ReadonlySet<string> = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
]);

/**
 * `env` without a repository chosen by the caller: git sets `GIT_DIR` for the
 * hooks it runs, so a build started from one would otherwise run the git
 * commands of its staged copy against the user's own repository.
 */
export const withoutRepository = <Value>(
  env: Readonly<Record<string, Value>>,
): Record<string, Value> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !REPOSITORY_VARIABLES.has(name)));

/**
 * The environment of a command that runs in the staged copy (install, hooks,
 * prebuild, native build). What the build itself sets, a profile's `env`
 * included, is passed on as it is.
 */
export const stagedEnvironment = (
  overrides: Readonly<Record<string, string>>,
): Effect.Effect<Record<string, string>, never, CliRuntime> =>
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    return { ...withoutRepository(yield* runtime.commandEnvironment()), ...overrides };
  });
