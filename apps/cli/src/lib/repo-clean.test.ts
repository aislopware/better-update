import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { DirtyRepoError } from "./exit-codes";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { ensureRepoClean } from "./repo-clean";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "repo-clean-"));
  execFileSync("git", ["init", "--quiet", dir]);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const check = (allowDirty: boolean) =>
  ensureRepoClean({ projectRoot: dir, allowDirty, label: "update publish" }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, makeInteractiveModeLayer(false))),
  );

describe(ensureRepoClean, () => {
  it.effect("passes a clean tree", () => check(false));

  it.effect("refuses one uncommitted file in CI, unless it is allowed", () =>
    Effect.gen(function* () {
      writeFileSync(path.join(dir, "app.js"), "");
      const error = yield* Effect.flip(check(false));
      expect(error).toBeInstanceOf(DirtyRepoError);
      expect(error.message).toContain("--allow-dirty");
      yield* check(true);
    }),
  );

  it.effect("refuses a tree git cannot read, with git's own reason", () =>
    Effect.gen(function* () {
      writeFileSync(path.join(dir, ".git", "index"), "damaged");
      const error = yield* Effect.flip(check(false));
      expect(error).toBeInstanceOf(DirtyRepoError);
      expect(error.message).toContain("git could not tell whether the working tree is clean");
      expect(error.message).toContain("index file");
      expect(error.message).toContain("--allow-dirty");
      yield* check(true);
    }),
  );

  it.effect("has nothing to check outside a repository", () =>
    Effect.gen(function* () {
      rmSync(path.join(dir, ".git"), { recursive: true });
      writeFileSync(path.join(dir, "app.js"), "");
      yield* check(false);
    }),
  );
});
