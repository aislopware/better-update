import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Exit, FileSystem } from "effect";
import { TestConsole } from "effect/testing";

import { makeOutputModeLayer } from "../../lib/output-mode";
import { failureError } from "../../lib/test-utils";
import { parseEnvironmentScopeArg, readDotenvFile } from "./helpers";

import type { BuildProfile } from "../../lib/build-profile";

const profileWith = (overrides: Partial<BuildProfile>): BuildProfile => ({
  name: "preview",
  environment: "preview",
  ...overrides,
});

describe(parseEnvironmentScopeArg, () => {
  it.effect("prefers an explicit environment over the profile's", () =>
    Effect.gen(function* () {
      expect(yield* parseEnvironmentScopeArg("staging", profileWith({}))).toBe("staging");
    }),
  );

  it.effect("falls back to the profile's environment, then production", () =>
    Effect.gen(function* () {
      expect(yield* parseEnvironmentScopeArg(undefined, profileWith({}))).toBe("preview");
      expect(yield* parseEnvironmentScopeArg(undefined, undefined)).toBe("production");
    }),
  );

  it.effect("attributes an invalid profile environment to its eas.json profile", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        parseEnvironmentScopeArg(undefined, profileWith({ environment: "Production" })),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(failureError(exit)?.message).toContain(
        'Invalid environment "Production" (from eas.json profile "preview")',
      );
    }),
  );

  it.effect("does not blame the profile for an invalid explicit environment", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(parseEnvironmentScopeArg("Bad Name", profileWith({})));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(failureError(exit)?.message).toContain('Invalid environment "Bad Name": must be');
    }),
  );
});

describe(readDotenvFile, () => {
  it.effect("reads values as dotenv does, and names the keys it leaves out", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = path.join(yield* fs.makeTempDirectoryScoped(), ".env");
      yield* fs.writeFileString(
        file,
        [
          "API_URL=https://example.com # public",
          `TOKEN="v" # quoted`,
          "COLOR=#fff",
          "npm_config_x=1",
          `PEM="-----BEGIN-----`,
          `abc==`,
          `-----END-----"`,
        ].join("\n"),
      );
      const entries = yield* readDotenvFile(file);
      expect(entries).toStrictEqual([
        { key: "API_URL", value: "https://example.com" },
        { key: "TOKEN", value: "v" },
        { key: "COLOR", value: "#fff" },
        { key: "PEM", value: "-----BEGIN-----\nabc==\n-----END-----" },
      ]);
      expect(yield* TestConsole.logLines).toStrictEqual([
        "Skipped 1 key(s) that are not uppercase letters, digits and underscores: npm_config_x.",
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(makeOutputModeLayer(false)),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.effect("names the keys it leaves out on stderr in JSON mode", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = path.join(yield* fs.makeTempDirectoryScoped(), ".env");
      yield* fs.writeFileString(file, "API_URL=x\nnpm_config_x=1\n");
      expect(yield* readDotenvFile(file)).toStrictEqual([{ key: "API_URL", value: "x" }]);
      expect(yield* TestConsole.errorLines).toStrictEqual([
        "Skipped 1 key(s) that are not uppercase letters, digits and underscores: npm_config_x.",
      ]);
      expect(yield* TestConsole.logLines).toStrictEqual([]);
    }).pipe(
      Effect.scoped,
      Effect.provide(makeOutputModeLayer(true)),
      Effect.provide(NodeServices.layer),
    ),
  );
});
