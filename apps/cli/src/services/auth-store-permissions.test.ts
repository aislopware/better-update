import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { AuthStore, AuthStoreLive } from "./auth-store";
import { CliRuntime } from "./cli-runtime";

let home = "";

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "bu-auth-permissions-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const withStore = <Success, Failure>(
  use: (store: AuthStore["Service"]) => Effect.Effect<Success, Failure>,
) =>
  AuthStore.pipe(
    Effect.flatMap(use),
    Effect.provide(
      AuthStoreLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeFileSystem.layer,
            Layer.succeed(CliRuntime, {
              argv: [],
              platform: "linux",
              cwd: Effect.succeed("/"),
              getEnv: () => Effect.succeed(undefined),
              homeDirectory: Effect.succeed(home),
              userName: Effect.succeed("example"),
              commandEnvironment: () => Effect.succeed({}),
              setExitCode: () => Effect.void,
            }),
          ),
        ),
      ),
    ),
  );

const mode = (file: string) => (statSync(file).mode % 0o1000).toString(8);

describe("the stored login token", () => {
  it.effect.each(["a new home", "a file others could read"])("is private: %s", (state) =>
    Effect.gen(function* () {
      const dir = path.join(home, ".better-update");
      const file = path.join(dir, "auth.json");
      if (state !== "a new home") {
        mkdirSync(dir);
        writeFileSync(file, "{}");
        chmodSync(dir, 0o755);
        chmodSync(file, 0o644);
      }
      expect(
        yield* withStore((store) => Effect.andThen(store.saveToken("t"), store.getToken)),
      ).toBe("t");
      expect([mode(dir), mode(file)]).toStrictEqual(["700", "600"]);
    }),
  );

  it.effect.each(["null", "[]", '"t"', "{}", '{"token":1}'])("%s is not a login", (content) =>
    Effect.gen(function* () {
      mkdirSync(path.join(home, ".better-update"));
      writeFileSync(path.join(home, ".better-update", "auth.json"), content);
      const error = yield* Effect.flip(withStore((store) => store.getToken));
      expect(error).toMatchObject({ _tag: "AuthRequiredError" });
    }),
  );
});
