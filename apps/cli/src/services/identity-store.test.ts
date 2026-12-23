import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import type { IdentityFile } from "@better-update/credentials-crypto";

import { createLocalIdentity, loadIdentityFileOrFail } from "../application/identity";
import { CliRuntime } from "./cli-runtime";
import { IdentityStore, IdentityStoreLive } from "./identity-store";

const DEVICE_FILE: IdentityFile = {
  version: 1,
  publicKey: "age1exampledevicerecipient",
  fingerprint: "SHA256:example",
  kdf: "argon2id",
  kdfParams: { time: 3, memory: 65_536, parallelism: 1 },
  salt: "c2FsdA==",
  cipher: "xchacha20poly1305",
  ct: "Y2lwaGVydGV4dA==",
};

const withHome = <Success, Failure>(
  run: (identityFile: string) => Effect.Effect<Success, Failure, IdentityStore>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const home = mkdtempSync(path.join(tmpdir(), "bu-identity-store-"));
      mkdirSync(path.join(home, ".better-update"));
      return home;
    }),
    (home) =>
      run(path.join(home, ".better-update", "identity.json")).pipe(
        Effect.provide(
          IdentityStoreLive.pipe(
            Layer.provide(
              Layer.merge(
                NodeFileSystem.layer,
                Layer.succeed(CliRuntime, {
                  homeDirectory: Effect.succeed(home),
                } as unknown as typeof CliRuntime.Service),
              ),
            ),
          ),
        ),
      ),
    (home) => Effect.sync(() => rmSync(home, { recursive: true, force: true })),
  );

describe("the stored device identity", () => {
  it.effect("is null when there is no file, and what was saved after that", () =>
    withHome(() =>
      Effect.gen(function* () {
        const store = yield* IdentityStore;
        expect(yield* store.load).toBeNull();
        yield* store.save(DEVICE_FILE);
        expect(yield* store.load).toStrictEqual(DEVICE_FILE);
      }),
    ),
  );

  it.effect.each([
    ["damaged", JSON.stringify(DEVICE_FILE).slice(0, -1), "is damaged"],
    ["from a newer CLI", JSON.stringify({ ...DEVICE_FILE, version: 2 }), "has version 2"],
  ] as const)("a file that is %s stops every command and is not replaced", ([, text, reason]) =>
    withHome((identityFile) =>
      Effect.gen(function* () {
        writeFileSync(identityFile, text);
        for (const error of [
          yield* Effect.flip(loadIdentityFileOrFail),
          yield* Effect.flip(createLocalIdentity("example passphrase")),
        ]) {
          expect(error._tag).toBe("IdentityError");
          expect(error.message).toContain(identityFile);
          expect(error.message).toContain(reason);
        }
        expect(readFileSync(identityFile, "utf8")).toBe(text);
      }),
    ),
  );

  it.effect("a file that cannot be read is not taken for a missing one", () =>
    withHome((identityFile) =>
      Effect.gen(function* () {
        // A directory in its place cannot be read as a file, also not by root.
        mkdirSync(identityFile);
        const error = yield* Effect.flip(loadIdentityFileOrFail);
        expect(error.message).toContain(`${identityFile} cannot be read`);
      }),
    ),
  );
});
