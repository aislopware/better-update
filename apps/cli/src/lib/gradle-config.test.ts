import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { FileSystem, Effect, Layer } from "effect";

import { readGradleConfig, resolveApplicationId } from "./gradle-config";
import { makeOutputModeLayer } from "./output-mode";

const run = <Ok, Err>(effect: Effect.Effect<Ok, Err, FileSystem.FileSystem>) =>
  effect.pipe(Effect.provide(NodeFileSystem.layer));

/** Write `android/app/build.gradle` into a fresh temp dir and return the android dir. */
const withGradle = (content: string, gradleModule = "app") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectory();
    const appDir = path.join(root, "android", gradleModule);
    yield* fs.makeDirectory(appDir, { recursive: true });
    yield* fs.writeFileString(path.join(appDir, "build.gradle"), content);
    return path.join(root, "android");
  });

describe(readGradleConfig, () => {
  it.effect("reads a static reverse-domain applicationId", () =>
    run(
      Effect.gen(function* () {
        const androidDir = yield* withGradle(
          `android {\n  defaultConfig {\n    applicationId "com.acme.app"\n    versionCode 7\n    versionName "1.2.3"\n  }\n}`,
        );
        const config = yield* readGradleConfig(androidDir);
        expect(config?.applicationId).toBe("com.acme.app");
        expect(config?.versionCode).toBe(7);
        expect(config?.versionName).toBe("1.2.3");
      }),
    ),
  );

  it.effect("treats an env-driven applicationId (react-native-config) as unresolved", () =>
    run(
      Effect.gen(function* () {
        const androidDir = yield* withGradle(
          `android {\n  defaultConfig {\n    applicationId project.env.get("APP_ID")\n    versionCode 9\n  }\n}`,
        );
        const config = yield* readGradleConfig(androidDir);
        // The raw Groovy expression is not a real package name — drop it so
        // callers fall back to the Expo/eas config value instead of failing.
        expect(config?.applicationId).toBeUndefined();
        // Other parseable fields still come through.
        expect(config?.versionCode).toBe(9);
      }),
    ),
  );

  it.effect("treats a `def` variable applicationId as unresolved", () =>
    run(
      Effect.gen(function* () {
        const androidDir = yield* withGradle(
          `def appId = "com.acme.app"\nandroid {\n  defaultConfig {\n    applicationId appId\n  }\n}`,
        );
        const config = yield* readGradleConfig(androidDir);
        expect(config?.applicationId).toBeUndefined();
      }),
    ),
  );

  it.effect("reads the android block after a one-line maven block with a URL", () =>
    run(
      Effect.gen(function* () {
        const androidDir = yield* withGradle(
          `repositories {\n  maven { url "https://maven.example.com/repo" }\n}\nandroid {\n  defaultConfig {\n    applicationId "com.example.app"\n    versionCode 7\n    versionName "1.2.3"\n  }\n}`,
        );
        expect(yield* readGradleConfig(androidDir)).toStrictEqual({
          applicationId: "com.example.app",
          versionCode: 7,
          versionName: "1.2.3",
        });
      }),
    ),
  );

  it.effect("ignores line comments and block comments containing a brace", () =>
    run(
      Effect.gen(function* () {
        const androidDir = yield* withGradle(
          `android {\n  /* signing {\n     moved to CI */\n  defaultConfig {\n    applicationId "com.example.app"\n    versionCode 7 // bump on release\n    /* } */\n    versionName "1.2.3"\n  }\n}`,
        );
        expect(yield* readGradleConfig(androidDir)).toStrictEqual({
          applicationId: "com.example.app",
          versionCode: 7,
          versionName: "1.2.3",
        });
      }),
    ),
  );

  it.effect.each([
    ['= "1.0"', "1.0"],
    ["'1.2.3'", "1.2.3"],
    ['"1.2.3-beta (4)"', "1.2.3-beta (4)"],
    ['"v2.0"', "v2.0"],
  ])("reads a literal versionName from: versionName %s", ([source, expected]) =>
    run(
      Effect.gen(function* () {
        const androidDir = yield* withGradle(
          `android {\n  defaultConfig {\n    applicationId 'com.example.app'\n    versionName ${source}\n  }\n}`,
        );
        expect(yield* readGradleConfig(androidDir)).toStrictEqual({
          applicationId: "com.example.app",
          versionName: expected,
        });
      }),
    ),
  );

  it.effect.each([
    // oxlint-disable-next-line no-template-curly-in-string -- Groovy interpolation, not a JS template
    '"${major}.${minor}"',
    "rootProject.ext.appVersion",
    "appVersion",
    "getVersionName()",
  ])("treats a computed versionName as unresolved: versionName %s", (source) =>
    run(
      Effect.gen(function* () {
        const androidDir = yield* withGradle(
          `android {\n  defaultConfig {\n    versionCode 7\n    versionName ${source}\n  }\n}`,
        );
        expect(yield* readGradleConfig(androidDir)).toStrictEqual({ versionCode: 7 });
      }),
    ),
  );

  it.effect.each(["100 * major + minor", 'project.env.get("CODE").toInteger()', "1.5"])(
    "treats a computed versionCode as unresolved: versionCode %s",
    (source) =>
      run(
        Effect.gen(function* () {
          const androidDir = yield* withGradle(
            `android {\n  defaultConfig {\n    applicationId "com.example.app"\n    versionCode ${source}\n  }\n}`,
          );
          expect(yield* readGradleConfig(androidDir)).toStrictEqual({
            applicationId: "com.example.app",
          });
        }),
      ),
  );

  it.effect("reads the given Gradle module", () =>
    run(
      Effect.gen(function* () {
        const androidDir = yield* withGradle(
          `android {\n  defaultConfig {\n    applicationId "com.example.mobile"\n  }\n}`,
          "mobile",
        );
        expect(yield* readGradleConfig(androidDir, "mobile")).toStrictEqual({
          applicationId: "com.example.mobile",
        });
        expect(yield* readGradleConfig(androidDir)).toBeUndefined();
      }),
    ),
  );

  it.effect("returns undefined when no build.gradle exists", () =>
    run(
      Effect.gen(function* () {
        const config = yield* readGradleConfig("/nonexistent-root/android");
        expect(config).toBeUndefined();
      }),
    ),
  );
});

describe(resolveApplicationId, () => {
  const resolve = (override: string | undefined, gradleId: string | undefined) =>
    resolveApplicationId({
      override,
      gradleConfig: gradleId === undefined ? undefined : { applicationId: gradleId },
      androidPackage: "com.example.config",
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, makeOutputModeLayer(true))));

  it.effect("takes the override, then Gradle, then the Android package", () =>
    Effect.gen(function* () {
      expect(yield* resolve("com.example.app.paid", "com.example.app")).toBe(
        "com.example.app.paid",
      );
      expect(yield* resolve(undefined, "com.example.app")).toBe("com.example.app");
      expect(yield* resolve(undefined, undefined)).toBe("com.example.config");
    }),
  );
});
