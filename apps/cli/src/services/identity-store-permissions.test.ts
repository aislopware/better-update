import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { generateIdentity, sealIdentity } from "@better-update/credentials-crypto";
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { CliRuntime } from "./cli-runtime";
import { IdentityStore, IdentityStoreLive } from "./identity-store";

let home = "";

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "bu-identity-permissions-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const layer = Layer.suspend(() =>
  IdentityStoreLive.pipe(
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
);

const mode = (file: string) => (statSync(file).mode % 0o1000).toString(8);

describe("the stored device identity", () => {
  it.effect.each(["a new home", "a file others could read"])("is private: %s", (state) =>
    Effect.gen(function* () {
      const dir = path.join(home, ".better-update");
      const file = path.join(dir, "identity.json");
      if (state !== "a new home") {
        mkdirSync(dir);
        writeFileSync(file, "{}");
        chmodSync(dir, 0o755);
        chmodSync(file, 0o644);
      }
      const { privateKey } = yield* Effect.promise(async () => generateIdentity());
      const sealed = yield* Effect.promise(async () =>
        sealIdentity({
          privateKey,
          passphrase: "example",
          kdfParams: { time: 1, memory: 64, parallelism: 1 },
        }),
      );
      yield* Effect.gen(function* () {
        const store = yield* IdentityStore;
        yield* store.save(sealed);
        expect(yield* store.load).toStrictEqual(sealed);
      }).pipe(Effect.provide(layer));
      expect([mode(dir), mode(file)]).toStrictEqual(["700", "600"]);
    }),
  );
});
