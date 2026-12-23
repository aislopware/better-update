import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { CliRuntime } from "../services/cli-runtime";
import { fingerprintCliArgs, resolveExpoWorkflow, runFingerprintFull } from "./fingerprint";
import { scriptedSpawner, stubSpawner } from "./test-spawner";

import type { SpawnedCommand } from "./test-spawner";

// ── helpers ───────────────────────────────────────────────────────

const runtimeLayer = Layer.succeed(CliRuntime, {
  commandEnvironment: (overrides: Record<string, string> = {}) =>
    Effect.succeed({ PATH: "/bin", ...overrides }),
} as unknown as CliRuntime["Service"]);

const provideSpawner = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  Effect.provide(
    Layer.merge(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner), runtimeLayer),
  );

const run = (envVars: Record<string, string> = {}) =>
  runFingerprintFull({ projectRoot: "/proj", envVars });

// ── runFingerprintFull ────────────────────────────────────────────

describe(runFingerprintFull, () => {
  it.effect("hashes with the project's variables on top of the shell environment", () =>
    Effect.gen(function* () {
      let command: SpawnedCommand | undefined;
      yield* run({ API_URL: "https://api.example.com" }).pipe(
        provideSpawner(
          scriptedSpawner((spawned) => {
            command = spawned;
            return { stdout: '{"hash":"h","sources":[]}' };
          }),
        ),
      );
      expect(command).toMatchObject({
        cwd: "/proj",
        env: { PATH: "/bin", API_URL: "https://api.example.com" },
      });
    }),
  );

  it.effect("returns the sources without the contents that were hashed", () =>
    Effect.gen(function* () {
      const stdout = JSON.stringify({
        hash: "deadbeef",
        sources: [
          { type: "file", filePath: "ios/Podfile", reasons: ["bareNativeDir"], hash: "h1" },
          {
            type: "contents",
            id: "expoConfig",
            contents: '{"extra":{"apiKey":"secret-value"}}',
            debugInfo: { hash: "h2", contents: "secret-value" },
            reasons: ["expoConfig"],
            hash: "h2",
          },
          { type: "dir", filePath: "assets", reasons: ["expoConfigIcon"], hash: null },
        ],
      });
      const result = yield* run().pipe(provideSpawner(stubSpawner(stdout)));
      expect(result).toStrictEqual({
        hash: "deadbeef",
        sources: [
          { type: "file", filePath: "ios/Podfile", reasons: ["bareNativeDir"], hash: "h1" },
          { type: "contents", id: "expoConfig", reasons: ["expoConfig"], hash: "h2" },
          { type: "dir", filePath: "assets", reasons: ["expoConfigIcon"], hash: null },
        ],
      });
    }),
  );

  it.effect("fails with what the tool printed when it exits non-zero", () =>
    Effect.gen(function* () {
      const error = yield* run().pipe(
        provideSpawner(stubSpawner("", { exitCode: 1, stderr: "Cannot find module 'left-pad'\n" })),
        Effect.flip,
      );
      expect(error.message).toBe(
        `Failed to run "@expo/fingerprint": exit code 1: Cannot find module 'left-pad'`,
      );
    }),
  );

  it.effect.each([
    { stdout: "not-json", reason: "as JSON" },
    { stdout: '{"sources":[]}', reason: '"hash"' },
  ])("fails when the output is $stdout", ({ stdout, reason }) =>
    Effect.gen(function* () {
      const error = yield* run().pipe(provideSpawner(stubSpawner(stdout)), Effect.flip);
      expect(error.message).toContain(reason);
    }),
  );
});

// ── fingerprintCliArgs (EAS per-platform + managed ignorePaths parity) ──

describe(fingerprintCliArgs, () => {
  it("omits --platform when no platform is given (combined hash)", () => {
    expect(fingerprintCliArgs("/proj", {})).toStrictEqual([
      "@expo/fingerprint",
      "fingerprint:generate",
      "/proj",
    ]);
  });

  it("threads --platform for a generic (bare) project, no ignore paths", () => {
    expect(fingerprintCliArgs("/proj", { platform: "ios", workflow: "generic" })).toStrictEqual([
      "@expo/fingerprint",
      "fingerprint:generate",
      "/proj",
      "--platform",
      "ios",
    ]);
  });

  it("adds native-dir --ignore-path filters for a managed project (EAS parity)", () => {
    expect(fingerprintCliArgs("/proj", { platform: "android", workflow: "managed" })).toStrictEqual(
      [
        "@expo/fingerprint",
        "fingerprint:generate",
        "/proj",
        "--platform",
        "android",
        "--ignore-path",
        "android/**/*",
        "--ignore-path",
        "ios/**/*",
      ],
    );
  });

  it("does not add ignore paths without a platform even if workflow is managed", () => {
    expect(fingerprintCliArgs("/proj", { workflow: "managed" })).toStrictEqual([
      "@expo/fingerprint",
      "fingerprint:generate",
      "/proj",
    ]);
  });
});

// ── resolveExpoWorkflow ────────────────────────────────────────────

const ANDROID_GRADLE = "android/app/build.gradle";
const ANDROID_MANIFEST = "android/app/src/main/AndroidManifest.xml";
const IOS_PROJECT = "ios/App.xcodeproj/project.pbxproj";

/** A project with these files; `git` runs in it and is a repository unless told otherwise. */
const makeProject = (files: Record<string, string>, options: { readonly git: boolean }) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "fingerprint-workflow-"));
      for (const [name, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        writeFileSync(path.join(dir, name), content);
      }
      if (options.git) {
        execFileSync("git", ["init", "-q"], { cwd: dir });
      }
      return dir;
    }),
    (dir) =>
      Effect.sync(() => {
        rmSync(dir, { recursive: true, force: true });
      }),
  );

const withServices = Effect.provide(NodeServices.layer);

describe(resolveExpoWorkflow, () => {
  it.effect.each([
    { platform: "android", files: { [ANDROID_GRADLE]: "" }, expected: "generic" },
    // A Kotlin build script has another name; the manifest still marks the project.
    {
      platform: "android",
      files: { "android/app/build.gradle.kts": "", [ANDROID_MANIFEST]: "" },
      expected: "generic",
    },
    { platform: "android", files: { "android/README.md": "" }, expected: "managed" },
    { platform: "ios", files: { [IOS_PROJECT]: "" }, expected: "generic" },
    { platform: "ios", files: { "ios/App.xcodeproj/xcuserdata/a": "" }, expected: "managed" },
    { platform: "ios", files: { "ios/README.md": "" }, expected: "managed" },
    {
      platform: "ios",
      files: { "ios/App/App.xcodeproj/project.pbxproj": "" },
      expected: "generic",
    },
    {
      platform: "ios",
      files: { "ios/Example.xcodeproj/project.pbxproj": "" },
      expected: "generic",
    },
    // Dependencies and sample apps are not the project's own.
    {
      platform: "ios",
      files: { "ios/Pods/Pods.xcodeproj/project.pbxproj": "" },
      expected: "managed",
    },
    {
      platform: "ios",
      files: { "ios/Lib/Example/App.xcodeproj/project.pbxproj": "" },
      expected: "managed",
    },
    { platform: "ios", files: { "package.json": "{}" }, expected: "managed" },
  ] as const)("$platform with $files is $expected", ({ platform, files, expected }) =>
    Effect.gen(function* () {
      const dir = yield* makeProject(files, { git: true });
      expect(yield* resolveExpoWorkflow(dir, platform)).toBe(expected);
    }).pipe(withServices),
  );

  // `expo prebuild` output in a managed project: a clean checkout has none.
  it.effect.each([
    { git: true, rules: { ".gitignore": "/ios\n/android\n" } },
    { git: false, rules: { ".gitignore": "/ios\n/android\n" } },
    { git: false, rules: { "ios/.gitignore": "*.xcodeproj\n", "android/.gitignore": "app/\n" } },
  ])("ignored native directories stay managed (git: $git, $rules)", ({ git, rules }) =>
    Effect.gen(function* () {
      const dir = yield* makeProject(
        { [ANDROID_GRADLE]: "", [ANDROID_MANIFEST]: "", [IOS_PROJECT]: "", ...rules },
        { git },
      );
      expect(yield* resolveExpoWorkflow(dir, "ios")).toBe("managed");
      expect(yield* resolveExpoWorkflow(dir, "android")).toBe("managed");
    }).pipe(withServices),
  );

  it.effect("a project in ios/ itself decides, not a nested one", () =>
    Effect.gen(function* () {
      const dir = yield* makeProject(
        {
          "ios/A/A.xcodeproj/project.pbxproj": "",
          [IOS_PROJECT]: "",
          ".gitignore": "/ios/App.xcodeproj\n",
        },
        { git: true },
      );
      expect(yield* resolveExpoWorkflow(dir, "ios")).toBe("managed");
    }).pipe(withServices),
  );

  it.effect("native files committed despite an ignore rule are the project's own", () =>
    Effect.gen(function* () {
      const dir = yield* makeProject({ [IOS_PROJECT]: "", ".gitignore": "/ios\n" }, { git: true });
      execFileSync("git", ["add", "--force", IOS_PROJECT], { cwd: dir });
      expect(yield* resolveExpoWorkflow(dir, "ios")).toBe("generic");
    }).pipe(withServices),
  );
});
