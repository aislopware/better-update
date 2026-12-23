import path from "node:path";

import { isRecord } from "@better-update/type-guards";
import { FileSystem, Context, Effect, Layer } from "effect";

import type { PlatformError } from "effect";

import { AuthRequiredError, LoginError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { parseRobotEnv } from "../lib/robot-env";
import { CliRuntime, NO_HOME_DIRECTORY } from "./cli-runtime";

export class AuthStore extends Context.Service<
  AuthStore,
  {
    /** The credential for API calls: BETTER_UPDATE_ROBOT, or else the stored login. */
    readonly getToken: Effect.Effect<string, AuthRequiredError>;
    /** The login on this machine alone, whatever the environment says. */
    readonly getStoredToken: Effect.Effect<string, AuthRequiredError>;
    /** Fails with `LoginError`: an `AuthRequiredError` would start the login all over. */
    readonly saveToken: (token: string) => Effect.Effect<void, LoginError>;
    /** Fails when the token is still on disk; having none stored is no failure. */
    readonly clearToken: Effect.Effect<void, PlatformError.PlatformError>;
  }
>()("cli/AuthStore") {}

export const AuthStoreLive = Layer.effect(
  AuthStore,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runtime = yield* CliRuntime;
    const homeDirectory = yield* runtime.homeDirectory;
    const authDir = path.join(homeDirectory, ".better-update");
    const authFile = path.join(authDir, "auth.json");

    const getStoredToken = Effect.gen(function* () {
      const content = yield* fs.readFileString(authFile).pipe(
        Effect.mapError(
          () =>
            new AuthRequiredError({
              message: "Not logged in. Run `better-update login` to authenticate.",
            }),
        ),
      );

      const parsed = yield* Effect.try({
        try: (): unknown => JSON.parse(content),
        catch: () =>
          new AuthRequiredError({
            message: "Corrupted auth file. Run `better-update login` to re-authenticate.",
          }),
      });
      if (!isRecord(parsed)) {
        return yield* new AuthRequiredError({
          message: "Invalid auth file. Run `better-update login` to re-authenticate.",
        });
      }
      const { token } = parsed;
      if (typeof token !== "string") {
        return yield* new AuthRequiredError({
          message: "Invalid auth file. Run `better-update login` to re-authenticate.",
        });
      }

      return token;
    });

    return {
      getStoredToken,
      getToken: Effect.gen(function* () {
        const robotEnv = yield* runtime.getEnv("BETTER_UPDATE_ROBOT");
        if (robotEnv) {
          const parsed = yield* parseRobotEnv(robotEnv).pipe(
            Effect.mapError(
              // Signing in cannot fix the variable, so do not offer it.
              (error) => new AuthRequiredError({ message: error.message, robotToken: true }),
            ),
          );
          if (parsed.bearer) {
            return parsed.bearer;
          }
        }

        return yield* getStoredToken;
      }),

      saveToken: (token: string) =>
        Effect.gen(function* () {
          if (homeDirectory === NO_HOME_DIRECTORY) {
            return yield* new LoginError({
              message:
                "Failed to save auth token: this user has no home directory. Set HOME to a directory of its own, then run `better-update login` again.",
            });
          }
          yield* fs.makeDirectory(authDir, { recursive: true });
          yield* fs.chmod(authDir, 0o700);
          yield* fs.writeFileString(authFile, `${JSON.stringify({ token }, null, 2)}\n`);
          yield* fs.chmod(authFile, 0o600);
          return undefined;
        }).pipe(
          Effect.catchTag("PlatformError", (cause) =>
            Effect.fail(
              new LoginError({ message: `Failed to save auth token: ${formatCause(cause)}` }),
            ),
          ),
        ),

      clearToken: fs.remove(authFile, { force: true }),
    };
  }),
);
