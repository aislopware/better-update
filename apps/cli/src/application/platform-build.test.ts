import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { fromGenericProfile } from "../lib/build-profile";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { makeOutputModeLayer } from "../lib/output-mode";
import { AppleAuth } from "../services/apple-auth";
import { CliRuntimeLive } from "../services/cli-runtime";
import { DeviceUnlockMemo } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { runPlatformBuild } from "./platform-build";
import { resolveAppMeta } from "./resolve-app-meta";
import { resolveAndroidTarget } from "./upload-workflow";

import type { runStep, RunStepCommand } from "../commands/build/run-step";
import type { AppMeta, BuildProfile } from "../lib/build-profile";
import type { buildUniversalApk } from "../lib/bundletool";
import type { ProjectType } from "../lib/detect-project-type";
import type { PlatformBuildInput } from "./platform-build";

const splitApk = (abi: string) => ({
  outputFile: `app-${abi}-release.apk`,
  filters: [{ filterType: "ABI", value: abi }],
});

const customSteps = vi.hoisted((): RunStepCommand[] => []);

// Stands in for `expo prebuild`, Gradle and custom commands: `runStep` needs
// Bun's pty, and what matters here is the project the build leaves behind.
// `bundle` tasks write an `.aab`, `assemble` tasks a set of ABI splits with no
// universal APK, a custom command `out/artifact`.
vi.mock(import("../commands/build/run-step"), async (importOriginal) => ({
  ...(await importOriginal()),
  runStep: ((step) =>
    Effect.sync(() => {
      if (step.command === "sh") {
        customSteps.push(step);
        mkdirSync(path.join(step.cwd, "out"), { recursive: true });
        writeFileSync(path.join(step.cwd, "out", "artifact"), "artifact");
      }
      const tasks = step.command === "./gradlew" ? step.args : [];
      for (const [, gradleModule = "app", task = ""] of tasks.map((arg) => arg.split(":"))) {
        const isBundle = task.startsWith("bundle");
        const dir = path.join(
          step.cwd,
          gradleModule,
          "build/outputs",
          isBundle ? "bundle" : "apk",
          "release",
        );
        const elements = isBundle ? [] : [splitApk("arm64-v8a"), splitApk("x86_64")];
        mkdirSync(dir, { recursive: true });
        for (const file of isBundle ? ["app.aab"] : elements.map((apk) => apk.outputFile)) {
          writeFileSync(path.join(dir, file), "artifact");
        }
        writeFileSync(path.join(dir, "output-metadata.json"), JSON.stringify({ elements }));
      }
    })) satisfies typeof runStep,
}));

vi.mock(import("../lib/bundletool"), async (importOriginal) => ({
  ...(await importOriginal()),
  resolveBundletool: Effect.succeed({ command: "bundletool", args: [] }),
  buildUniversalApk: ((_tool, params) =>
    Effect.sync(() => {
      const apk = path.join(params.workDir, "universal.apk");
      writeFileSync(apk, "apk");
      return apk;
    })) satisfies typeof buildUniversalApk,
}));

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  CliRuntimeLive,
  makeOutputModeLayer(true),
  makeInteractiveModeLayer(false),
  // The signing services: a build without credentials calls none of them.
  Layer.mock(AppleAuth, {
    buildRequestContext: vi.fn<AppleAuth["Service"]["buildRequestContext"]>(),
  }),
  Layer.mock(DeviceUnlockMemo, {}),
  Layer.mock(IdentityStore, {}),
);

/** Write a project, hand it to `use`, and remove it. */
const inProject = <Value, Err, Services>(
  files: Readonly<Record<string, string>>,
  use: (projectRoot: string) => Effect.Effect<Value, Err, Services>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "bu-platform-build-")));
      for (const [file, content] of Object.entries(files)) {
        const full = path.join(dir, file);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
      }
      return dir;
    }),
    use,
    (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );

const androidProfile = (
  android: Partial<NonNullable<Parameters<typeof fromGenericProfile>[0]["android"]>>,
): BuildProfile =>
  fromGenericProfile(
    { withoutCredentials: true, android: { format: "apk", distribution: "direct", ...android } },
    "production",
  );

const build = (options: {
  readonly projectRoot: string;
  readonly projectType: ProjectType;
  readonly profile: BuildProfile;
  readonly expoAppMeta?: AppMeta;
}) =>
  Effect.gen(function* () {
    const appMeta = yield* resolveAppMeta({ ...options, platform: "android" });
    const tempDir = path.join(options.projectRoot, ".tmp");
    mkdirSync(tempDir);
    return yield* runPlatformBuild({
      ...options,
      // `withoutCredentials` keeps the build off the API.
      api: {} as unknown as PlatformBuildInput["api"],
      platform: "android",
      appMeta,
      envVars: {},
      appEnvVars: {},
      projectId: "project-1",
      tempDir,
      packageManager: "bun",
      updateChannel: undefined,
      freezeCredentials: true,
      rawOutput: undefined,
    });
  });

const defaultConfig = (body: string) => `android {\n  defaultConfig {\n    ${body}\n  }\n}\n`;

const EXPO_META: AppMeta = {
  bundleId: undefined,
  androidPackage: "com.example.app.dev",
  appVersion: "1.0.0",
  buildNumber: "1",
  rawRuntimeVersion: undefined,
};

describe("Android platform build", () => {
  it.effect("uses the eas.json applicationId of a flavor over the defaultConfig one", () =>
    inProject(
      { "android/app/build.gradle": defaultConfig('applicationId "com.example.app"') },
      (projectRoot) =>
        Effect.gen(function* () {
          const profile = androidProfile({ applicationId: "com.example.app.paid" });
          const result = yield* build({ projectRoot, projectType: "native", profile });
          expect(result.bundleId).toBe("com.example.app.paid");

          const appMeta = yield* resolveAppMeta({
            projectType: "native",
            platform: "android",
            projectRoot,
            profile,
          });
          const upload = yield* resolveAndroidTarget(profile, appMeta, projectRoot, "app.apk");
          expect(upload.bundleId).toBe("com.example.app.paid");
        }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("ignores the android/ directory that prebuild is about to replace", () =>
    inProject(
      { "android/app/build.gradle": defaultConfig('applicationId "com.example.app"') },
      (projectRoot) =>
        Effect.gen(function* () {
          const result = yield* build({
            projectRoot,
            projectType: "expo",
            profile: androidProfile({}),
            expoAppMeta: EXPO_META,
          });
          expect(result.bundleId).toBe("com.example.app.dev");
        }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("a versionCode override leaves every versionName alone", () => {
    const gradle = (versionCode: number) => `android {
  productFlavors { free { versionName "2.0.0-free" } }
  defaultConfig {
    applicationId "com.example.app"
    versionCode ${versionCode}
    versionName "2.0.0"
  }
}
`;
    return inProject({ "android/app/build.gradle": gradle(16) }, (projectRoot) =>
      Effect.gen(function* () {
        const profile = androidProfile({ versionCode: "17" });
        yield* build({ projectRoot, projectType: "bare", profile });
        expect(readFileSync(path.join(projectRoot, "android/app/build.gradle"), "utf8")).toBe(
          gradle(17),
        );
      }),
    ).pipe(Effect.provide(testLayer));
  });

  it.effect("patches no version that the profile's flavor sets itself", () => {
    const gradle = `android {
  productFlavors { paid { versionCode 9 } }
  defaultConfig { applicationId "com.example.app"; versionCode 16 }
}
`;
    return inProject({ "android/app/build.gradle": gradle }, (projectRoot) =>
      Effect.gen(function* () {
        const profile = androidProfile({ flavor: "paid", versionCode: "17" });
        // The stand-in for Gradle writes no output for a flavor.
        yield* Effect.exit(build({ projectRoot, projectType: "bare", profile }));
        expect(readFileSync(path.join(projectRoot, "android/app/build.gradle"), "utf8")).toBe(
          gradle,
        );
      }),
    ).pipe(Effect.provide(testLayer));
  });

  it.effect("converts the bundle when Gradle wrote only split APKs beside it", () =>
    inProject(
      { "android/app/build.gradle": defaultConfig('applicationId "com.example.app"') },
      (projectRoot) =>
        Effect.gen(function* () {
          const profile = androidProfile({ format: "aab", distribution: "play-store" });
          const { build: output } = yield* build({ projectRoot, projectType: "native", profile });
          expect(path.basename(output.artifactPath)).toBe("app.aab");
          expect(path.basename(output.installArtifact?.path ?? "")).toBe("universal.apk");
        }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("reads and versions the profile's Gradle module", () =>
    inProject(
      {
        "android/mobile/build.gradle": defaultConfig(
          'applicationId "com.example.mobile"\n    versionCode = 1',
        ),
      },
      (projectRoot) =>
        Effect.gen(function* () {
          const profile = androidProfile({ module: "mobile", versionCode: "17" });
          const result = yield* build({ projectRoot, projectType: "native", profile });
          expect(result.bundleId).toBe("com.example.mobile");
          expect(existsSync(result.build.artifactPath)).toBe(true);
          expect(
            readFileSync(path.join(projectRoot, "android/mobile/build.gradle"), "utf8"),
          ).toContain("versionCode = 17");
        }),
    ).pipe(Effect.provide(testLayer)),
  );
});

/** An iOS build by a custom command, and which parts of the API it asked for. */
const customIosBuild = (profile: Parameters<typeof fromGenericProfile>[0]) =>
  inProject({}, (projectRoot) =>
    Effect.gen(function* () {
      customSteps.length = 0;
      const requested: string[] = [];
      const exit = yield* Effect.exit(
        runPlatformBuild({
          api: new Proxy({} as unknown as PlatformBuildInput["api"], {
            get: (_target, group) => {
              requested.push(String(group));
              throw new Error("no API call expected");
            },
          }),
          platform: "ios",
          profile: fromGenericProfile(
            { ...profile, custom: { ios: { command: "make app", artifactPath: "out/artifact" } } },
            "production",
          ),
          projectType: "native",
          appMeta: { ...EXPO_META, bundleId: "com.example.app" },
          envVars: { APP_VARIANT: "example" },
          appEnvVars: {},
          projectId: "project-1",
          projectRoot,
          tempDir: path.join(projectRoot, ".tmp"),
          packageManager: "bun",
          updateChannel: undefined,
          freezeCredentials: true,
          rawOutput: undefined,
        }),
      );
      return { exit, requested };
    }),
  ).pipe(Effect.provide(testLayer));

describe("custom iOS platform build", () => {
  it.effect.each([
    { name: "a simulator profile", profile: { ios: { simulator: true } } },
    { name: "a withoutCredentials profile", profile: { withoutCredentials: true, ios: {} } },
  ])("asks for no signing credentials with $name", ({ profile }) =>
    Effect.gen(function* () {
      const { exit, requested } = yield* customIosBuild(profile);
      expect(exit).toMatchObject({ _tag: "Success" });
      expect(requested).toStrictEqual([]);
      expect(customSteps).toHaveLength(1);
      const names = Object.keys(customSteps[0]?.env ?? {});
      expect(names).toContain("APP_VARIANT");
      expect(names.filter((name) => name.startsWith("BETTER_UPDATE_IOS_"))).toStrictEqual([]);
    }),
  );

  it.effect("asks for them before it runs the command of a device profile", () =>
    Effect.gen(function* () {
      const { exit, requested } = yield* customIosBuild({ ios: {} });
      expect(exit).toMatchObject({ _tag: "Failure" });
      expect(requested).not.toStrictEqual([]);
      expect(customSteps).toStrictEqual([]);
    }),
  );
});
