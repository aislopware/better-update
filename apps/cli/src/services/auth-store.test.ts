import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { AuthStore, AuthStoreLive } from "./auth-store";
import { CliRuntime, NO_HOME_DIRECTORY } from "./cli-runtime";

const withHome = <Success, Failure>(
  run: (authFile: string) => Effect.Effect<Success, Failure, AuthStore>,
  robotEnv?: string,
  homeDirectory?: string,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "bu-auth-store-"))),
    (home) =>
      run(path.join(home, ".better-update", "auth.json")).pipe(
        Effect.provide(
          AuthStoreLive.pipe(
            Layer.provide(
              Layer.mergeAll(
                NodeFileSystem.layer,
                Layer.succeed(CliRuntime, {
                  argv: [],
                  platform: "linux",
                  cwd: Effect.succeed("/"),
                  getEnv: (name) =>
                    Effect.succeed(name === "BETTER_UPDATE_ROBOT" ? robotEnv : undefined),
                  homeDirectory: Effect.succeed(homeDirectory ?? home),
                  userName: Effect.succeed("example"),
                  commandEnvironment: () => Effect.succeed({}),
                  setExitCode: () => Effect.void,
                }),
              ),
            ),
          ),
        ),
      ),
    (home) =>
      Effect.sync(() => {
        rmSync(home, { recursive: true, force: true });
      }),
  );

describe("the stored login", () => {
  it.effect("clearToken removes the stored login, and accepts that there is none", () =>
    withHome((authFile) =>
      Effect.gen(function* () {
        const store = yield* AuthStore;
        yield* store.clearToken;
        yield* store.saveToken("cli_token");
        expect(yield* store.getToken).toBe("cli_token");
        yield* store.clearToken;
        expect(existsSync(authFile)).toBe(false);
      }),
    ),
  );

  it.effect("clearToken fails, naming the path, when the file cannot be removed", () =>
    withHome((authFile) =>
      Effect.gen(function* () {
        // A full directory in its place is not removed, also not for root.
        mkdirSync(path.join(authFile, "entry"), { recursive: true });
        const store = yield* AuthStore;
        const error = yield* store.clearToken.pipe(Effect.flip);
        expect(error._tag).toBe("PlatformError");
        expect(error.message).toContain(authFile);
      }),
    ),
  );

  // An AuthRequiredError would make `runCommand` open the browser for another login.
  it.effect("a token that cannot be saved is a failed login, not a missing one", () =>
    withHome((authFile) =>
      Effect.gen(function* () {
        // A plain file in place of the directory cannot be written into, also not by root.
        writeFileSync(path.dirname(authFile), "example");
        const store = yield* AuthStore;
        const error = yield* store.saveToken("cli_token").pipe(Effect.flip);
        expect(error._tag).toBe("LoginError");
        expect(error.message).toContain("Failed to save auth token");
      }),
    ),
  );

  it.effect("a user without a home directory is told to set HOME", () =>
    withHome(
      () =>
        Effect.gen(function* () {
          const store = yield* AuthStore;
          const error = yield* store.saveToken("cli_token").pipe(Effect.flip);
          expect(error).toMatchObject({
            _tag: "LoginError",
            message: expect.stringContaining("Set HOME"),
          });
          expect(existsSync(NO_HOME_DIRECTORY)).toBe(false);
        }),
      undefined,
      NO_HOME_DIRECTORY,
    ),
  );

  it.effect("a malformed BETTER_UPDATE_ROBOT is not something a login can fix", () =>
    withHome(
      () =>
        Effect.gen(function* () {
          const store = yield* AuthStore;
          const error = yield* store.getToken.pipe(Effect.flip);
          expect(error).toMatchObject({ _tag: "AuthRequiredError", robotToken: true });
        }),
      "not-a-robot",
    ),
  );
});
