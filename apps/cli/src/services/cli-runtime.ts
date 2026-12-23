import { userInfo } from "node:os";
import process from "node:process";

import { Context, Effect, Layer } from "effect";

const definedEnvironment = (): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) =>
      typeof value === "string" ? [[key, value] as const] : [],
    ),
  );

/**
 * Stands in for the home of a user who has none (no HOME, no passwd entry), as
 * Debian names it: nothing is found there and nothing can be saved. Never the
 * working directory, where a token would end up in the project.
 */
export const NO_HOME_DIRECTORY = "/nonexistent";

const passwdHomeDirectory = (): string => {
  // `userInfo` throws when the user id has no passwd entry.
  try {
    return userInfo().homedir || NO_HOME_DIRECTORY;
  } catch {
    return NO_HOME_DIRECTORY;
  }
};

export class CliRuntime extends Context.Service<
  CliRuntime,
  {
    readonly argv: readonly string[];
    readonly platform: NodeJS.Platform;
    readonly cwd: Effect.Effect<string>;
    readonly getEnv: (name: string) => Effect.Effect<string | undefined>;
    readonly homeDirectory: Effect.Effect<string>;
    readonly userName: Effect.Effect<string>;
    readonly commandEnvironment: (
      overrides?: Readonly<Record<string, string>>,
    ) => Effect.Effect<Readonly<Record<string, string>>>;
    readonly setExitCode: (code: number) => Effect.Effect<void>;
  }
>()("cli/CliRuntime") {}

export const CliRuntimeLive = Layer.succeed(CliRuntime, {
  argv: [...process.argv],
  platform: process.platform,
  cwd: Effect.sync(() => process.cwd()),
  getEnv: (name: string) => Effect.sync(() => process.env[name]),
  // `||`, because a service or a container may set HOME to an empty string.
  homeDirectory: Effect.sync(
    () => process.env["HOME"] || process.env["USERPROFILE"] || passwdHomeDirectory(),
  ),
  userName: Effect.sync(() => process.env["USER"] ?? process.env["USERNAME"] ?? "better-update"),
  commandEnvironment: (overrides = {}) =>
    Effect.sync(() => ({
      ...definedEnvironment(),
      ...overrides,
    })),
  setExitCode: (code: number) =>
    Effect.sync(() => {
      process.exitCode = code;
    }),
});
