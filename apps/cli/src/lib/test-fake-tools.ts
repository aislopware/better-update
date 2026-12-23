import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";

import { CliRuntimeLive } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { makeOutputModeLayer } from "./output-mode";

/** A private temp dir for the enclosing scope. */
export const scopedTempDir = Effect.acquireRelease(
  Effect.promise(async () => mkdtemp(path.join(tmpdir(), "better-update-test-"))),
  (dir) => Effect.promise(async () => rm(dir, { recursive: true, force: true })),
);

/**
 * Put `sh` scripts in front of the real tools on `PATH` for the enclosing
 * scope, so code that shells out runs without Xcode or an Apple account.
 * Yields the directory the scripts are in, which they reach as `$TOOL_DIR`.
 */
export const fakeTools = (scripts: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const dir = yield* scopedTempDir;
    yield* Effect.promise(async () => {
      await Promise.all(
        Object.entries(scripts).map(async ([name, body]) => {
          const file = path.join(dir, name);
          await writeFile(file, `#!/bin/sh\nTOOL_DIR='${dir}'\n${body}\n`);
          await chmod(file, 0o755);
        }),
      );
    });
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const previous = process.env["PATH"];
        process.env["PATH"] = `${dir}:${previous}`;
        return previous;
      }),
      (previous) =>
        Effect.sync(() => {
          process.env["PATH"] = previous;
        }),
    );
    return dir;
  });

/** The services a build step may ask for, for a run that prompts for nothing and holds no secrets. */
export const quietServices = Layer.mergeAll(
  NodeServices.layer,
  CliRuntimeLive,
  DeviceUnlockMemoLive,
  makeInteractiveModeLayer(false),
  makeOutputModeLayer(true),
  Layer.succeed(IdentityStore, {
    load: Effect.sync(() => null),
    save: () => Effect.void,
    clear: Effect.void,
  }),
);
