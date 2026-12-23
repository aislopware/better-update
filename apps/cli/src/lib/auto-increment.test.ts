import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Console, Effect, Exit } from "effect";
import { TestConsole } from "effect/testing";

import {
  applyAutoIncrement,
  bumpBuildNumber,
  bumpVersion,
  bumpVersionCode,
} from "./auto-increment";
import { BuildProfileError } from "./exit-codes";
import { readExpoConfig } from "./expo-config";
import { makeOutputModeLayer } from "./output-mode";
import { scopedTempDir } from "./test-fake-tools";
import { failureError } from "./test-utils";

describe(bumpBuildNumber, () => {
  it.effect("increments a numeric string", () =>
    Effect.gen(function* () {
      expect(yield* bumpBuildNumber("1")).toBe("2");
      expect(yield* bumpBuildNumber("42")).toBe("43");
      expect(yield* bumpBuildNumber("999")).toBe("1000");
    }),
  );

  it.effect("treats undefined as starting from 0 (next is 1)", () =>
    Effect.gen(function* () {
      expect(yield* bumpBuildNumber(undefined)).toBe("1");
    }),
  );

  it.effect.each([
    ["1.0.42", "1.0.43"],
    ["2024.12.5", "2024.12.6"],
    ["1.9", "1.10"],
    // Past Number.MAX_SAFE_INTEGER.
    ["20241222101112131415", "20241222101112131416"],
  ])("increments only the last part of %s", ([current, next]) =>
    Effect.gen(function* () {
      expect(yield* bumpBuildNumber(current)).toBe(next);
    }),
  );

  it.effect("increments a JSON number, which hand-written app.json files carry", () =>
    Effect.gen(function* () {
      expect(yield* bumpBuildNumber(42)).toBe("43");
    }),
  );

  it.effect.each(["abc", "12abc", "", "1.", ".1", "1..2", "1.2.3.4", "-1", "1.0.0-rc.1"])(
    "fails on %j instead of guessing",
    (current) =>
      Effect.gen(function* () {
        const error = yield* bumpBuildNumber(current).pipe(Effect.flip);
        expect(error).toBeInstanceOf(BuildProfileError);
        expect(error.message).toContain(
          `current value "${current}" is not one to three dot-separated integers`,
        );
      }),
  );
});

describe(bumpVersionCode, () => {
  it.effect("increments an integer", () =>
    Effect.gen(function* () {
      expect(yield* bumpVersionCode(1)).toBe(2);
      expect(yield* bumpVersionCode(99)).toBe(100);
    }),
  );

  it.effect("treats undefined as 0 (next is 1)", () =>
    Effect.gen(function* () {
      expect(yield* bumpVersionCode(undefined)).toBe(1);
    }),
  );

  it.effect("increments the string spelling hand-written app.json files carry", () =>
    Effect.gen(function* () {
      expect(yield* bumpVersionCode("41")).toBe(42);
    }),
  );

  it.effect("fails on a non-numeric string", () =>
    Effect.gen(function* () {
      const exit = yield* bumpVersionCode("nope").pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)).toBeInstanceOf(BuildProfileError);
      }
    }),
  );

  it.effect("fails on non-integer (decimal)", () =>
    Effect.gen(function* () {
      const exit = yield* bumpVersionCode(1.5).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)).toBeInstanceOf(BuildProfileError);
      }
    }),
  );

  it.effect("fails on negative", () =>
    Effect.gen(function* () {
      const exit = yield* bumpVersionCode(-1).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});

describe(bumpVersion, () => {
  it.effect("bumps the patch on plain semver", () =>
    Effect.gen(function* () {
      expect(yield* bumpVersion("1.0.0")).toBe("1.0.1");
      expect(yield* bumpVersion("0.9.99")).toBe("0.9.100");
    }),
  );

  it.effect("preserves the pre-release / build suffix when present", () =>
    Effect.gen(function* () {
      expect(yield* bumpVersion("1.2.3-beta")).toBe("1.2.4-beta");
      expect(yield* bumpVersion("1.0.0-rc.1+abc")).toBe("1.0.1-rc.1+abc");
    }),
  );

  it.effect("fails when version is missing", () =>
    Effect.gen(function* () {
      const exit = yield* bumpVersion(undefined).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)?.message).toContain("no `version` field");
      }
    }),
  );

  it.effect("fails on non-semver input", () =>
    Effect.gen(function* () {
      const exit = yield* bumpVersion("not-a-version").pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)?.message).toContain("not a semver");
      }
    }),
  );
});

describe(applyAutoIncrement, () => {
  const bump = (json: boolean) =>
    Effect.gen(function* () {
      const projectRoot = yield* Effect.acquireRelease(
        Effect.promise(async () => mkdtemp(path.join(os.tmpdir(), "bu-auto-increment-"))),
        (dir) => Effect.promise(async () => rm(dir, { recursive: true, force: true })),
      );
      const appJson = path.join(projectRoot, "app.json");
      const expo = { name: "Example", slug: "example", ios: { buildNumber: "1" } };
      yield* Effect.promise(async () => writeFile(appJson, JSON.stringify({ expo })));
      yield* Effect.promise(async () => writeFile(path.join(projectRoot, "package.json"), "{}"));
      const stdout: unknown[] = [];
      yield* applyAutoIncrement({
        projectRoot,
        platform: "ios",
        config: expo,
        iosMode: "buildNumber",
      }).pipe(
        Effect.provide(makeOutputModeLayer(json)),
        Effect.provideService(Console.Console, {
          ...globalThis.console,
          log: (line: unknown) => stdout.push(line),
        }),
      );
      expect(yield* Effect.promise(async () => readFile(appJson, "utf8"))).toContain('"2"');
      return stdout;
    });

  const setUp = (files: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const dir = yield* scopedTempDir;
      // @expo/config wants a real path, and the macOS temp directory is a symlink.
      const projectRoot = yield* Effect.promise(async () => realpath(dir));
      yield* Effect.promise(async () => {
        await Promise.all(
          Object.entries({ "package.json": "{}", ...files }).map(async ([name, text]) =>
            writeFile(path.join(projectRoot, name), text),
          ),
        );
      });
      return projectRoot;
    });

  it.effect.each([
    ["throws without", 'if (!process.env.APP_VARIANT) throw new Error("APP_VARIANT is not set");'],
    [
      "takes another branch without",
      'if (!process.env.APP_VARIANT) return { name: "x", slug: "x" };',
    ],
  ])("writes back a config that %s the build's variables", ([, guard]) =>
    Effect.gen(function* () {
      const projectRoot = yield* setUp({
        "app.json": '{"expo":{"name":"App","slug":"app","ios":{"buildNumber":"7"}}}',
        "app.config.js": `module.exports = ({ config }) => { ${guard} return config; };`,
      });
      const envVars = { APP_VARIANT: "preview" };
      const config = yield* readExpoConfig(projectRoot, envVars);
      yield* applyAutoIncrement({
        projectRoot,
        platform: "ios",
        config,
        iosMode: "buildNumber",
        envVars,
      });
      expect((yield* readExpoConfig(projectRoot, envVars)).ios?.buildNumber).toBe("8");
      expect(process.env["APP_VARIANT"]).toBeUndefined();
      expect(yield* TestConsole.warnLines).toStrictEqual([]);
    }).pipe(Effect.provide(makeOutputModeLayer(false))),
  );

  it.effect("says that it removed the comments of app.json", () =>
    Effect.gen(function* () {
      const projectRoot = yield* setUp({
        "app.json": '{\n  // keep\n  "expo": { "name": "App", "slug": "app" }\n}\n',
      });
      const bumped = Effect.gen(function* () {
        const config = yield* readExpoConfig(projectRoot);
        yield* applyAutoIncrement({
          projectRoot,
          platform: "ios",
          config,
          iosMode: "buildNumber",
        });
        return (yield* TestConsole.warnLines).map(String);
      });
      expect(yield* bumped).toStrictEqual([
        expect.stringContaining("autoIncrement: app.json had comments"),
      ]);
      // It is plain JSON now, so the next build has nothing to add.
      expect(yield* bumped).toHaveLength(1);
      expect((yield* readExpoConfig(projectRoot)).ios?.buildNumber).toBe("2");
    }).pipe(Effect.provide(makeOutputModeLayer(false))),
  );

  it.effect("reports the bump on stdout in human mode only", () =>
    Effect.gen(function* () {
      expect(yield* bump(false)).toStrictEqual([
        expect.stringContaining("autoIncrement: bumped ios.buildNumber=2"),
      ]);
      expect(yield* bump(true)).toStrictEqual([]);
    }),
  );
});
