import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Exit, FileSystem } from "effect";

import { fromGenericProfile, readBuildProfile, readRuntimeVersionMeta } from "./build-profile";
import { BuildProfileError } from "./exit-codes";
import { readAppMeta } from "./expo-config";
import { failureError } from "./test-utils";

import type { EasBuildProfile } from "./eas-config";
import type { ExpoConfig } from "./expo-config";

// ── fromGenericProfile (pure EAS→BuildProfile mapping) ────────────────

describe(fromGenericProfile, () => {
  it("derives ios=ad-hoc + android=apk/direct from distribution=internal", () => {
    const profile = fromGenericProfile({ distribution: "internal" }, "preview");
    expect(profile.name).toBe("preview");
    expect(profile.environment).toBe("preview");
    expect(profile.ios?.distribution).toBe("ad-hoc");
    expect(profile.android?.format).toBe("apk");
    expect(profile.android?.distribution).toBe("direct");
  });

  it("derives ios=app-store + android=aab/play-store from distribution=store", () => {
    const profile = fromGenericProfile({ distribution: "store" }, "production");
    expect(profile.ios?.distribution).toBe("app-store");
    expect(profile.android?.format).toBe("aab");
    expect(profile.android?.distribution).toBe("play-store");
  });

  it("derives ios=development from developmentClient=true", () => {
    const profile = fromGenericProfile({ developmentClient: true }, "development");
    expect(profile.ios?.distribution).toBe("development");
    expect(profile.android?.format).toBe("apk");
  });

  it("developmentClient=true defaults ios.buildConfiguration to Debug and android.buildType to debug", () => {
    const profile = fromGenericProfile({ developmentClient: true }, "development");
    expect(profile.ios?.buildConfiguration).toBe("Debug");
    expect(profile.android?.buildType).toBe("debug");
    expect(profile.developmentClient).toBe(true);
  });

  it("explicit ios.buildConfiguration overrides the developmentClient Debug default", () => {
    const profile = fromGenericProfile(
      {
        developmentClient: true,
        ios: { buildConfiguration: "Release" },
      },
      "dev-release",
    );
    expect(profile.ios?.buildConfiguration).toBe("Release");
  });

  it("explicit android.buildType overrides the developmentClient debug default", () => {
    const profile = fromGenericProfile(
      {
        developmentClient: true,
        android: { buildType: "release" },
      },
      "dev-release",
    );
    expect(profile.android?.buildType).toBe("release");
  });

  it("non-dev profile leaves buildConfiguration/buildType undefined for runtime defaults", () => {
    const profile = fromGenericProfile({ distribution: "store" }, "production");
    expect(profile.ios?.buildConfiguration).toBeUndefined();
    expect(profile.android?.buildType).toBeUndefined();
    expect(profile.developmentClient).toBeUndefined();
  });

  it("threads withoutCredentials onto the resolved BuildProfile", () => {
    const profile = fromGenericProfile(
      { developmentClient: true, withoutCredentials: true },
      "dev-no-creds",
    );
    expect(profile.withoutCredentials).toBe(true);
  });

  it("ios.distribution override takes precedence over distribution+developmentClient", () => {
    const profile = fromGenericProfile(
      {
        distribution: "store",
        developmentClient: true,
        ios: { distribution: "enterprise" },
      },
      "enterprise",
    );
    expect(profile.ios?.distribution).toBe("enterprise");
  });

  it("android.format override takes precedence over distribution-derived default", () => {
    const profile = fromGenericProfile(
      {
        distribution: "store",
        android: { format: "apk", distribution: "direct" },
      },
      "preview-store",
    );
    expect(profile.android?.format).toBe("apk");
    expect(profile.android?.distribution).toBe("direct");
  });

  it("declares only android for an android-only profile, but still resolves ios (EAS: every profile builds both)", () => {
    const profile = fromGenericProfile({ android: { format: "apk" } }, "android-only");
    expect(profile.declaredPlatforms).toStrictEqual(["android"]);
    expect(profile.android?.format).toBe("apk");
    expect(profile.ios?.distribution).toBe("app-store");
  });

  it("declares only ios when only ios is intended, with android defaulting to a store bundle", () => {
    const profile = fromGenericProfile({ ios: { distribution: "app-store" } }, "ios-only");
    expect(profile.declaredPlatforms).toStrictEqual(["ios"]);
    expect(profile.ios?.distribution).toBe("app-store");
    expect(profile.android?.format).toBe("aab");
  });

  it("defaults distribution to store when an ios section sets none (ios-simulator profile)", () => {
    const profile = fromGenericProfile({ ios: { simulator: true } }, "ios-simulator");
    expect(profile.ios?.distribution).toBe("app-store");
    expect(profile.ios?.simulator).toBe(true);
  });

  it("builds both platforms as store from a profile that names no platform (EAS default production)", () => {
    const profile = fromGenericProfile({ autoIncrement: true }, "production");
    expect(profile.declaredPlatforms).toStrictEqual(["ios", "android"]);
    expect(profile.ios?.distribution).toBe("app-store");
    expect(profile.ios?.autoIncrement).toBe("buildNumber");
    expect(profile.android?.format).toBe("aab");
    expect(profile.android?.distribution).toBe("play-store");
  });

  it("defaults an android section with no format to an app bundle", () => {
    const profile = fromGenericProfile({ android: { gradleCommand: ":app:bundleRelease" } }, "p");
    expect(profile.android?.format).toBe("aab");
  });

  it("leaves a desktop-only profile without mobile sections", () => {
    const profile = fromGenericProfile({ macos: { artifact: "dmg" } }, "desktop");
    expect(profile.ios).toBeUndefined();
    expect(profile.android).toBeUndefined();
    expect(profile.declaredPlatforms).toBeUndefined();
    expect(profile.macos?.distribution).toBe("developer-id");
  });

  it("propagates channel + env from the EAS profile", () => {
    const profile = fromGenericProfile(
      {
        distribution: "internal",
        channel: "preview",
        env: { API_URL: "https://staging.example" },
      },
      "preview",
    );
    expect(profile.channel).toBe("preview");
    expect(profile.env).toStrictEqual({ API_URL: "https://staging.example" });
  });

  it("maps generic iOS fields (workspace/project/podInstall) onto the profile", () => {
    const profile = fromGenericProfile(
      {
        ios: {
          distribution: "app-store",
          workspace: "ios/App.xcworkspace",
          project: "ios/App.xcodeproj",
          podInstall: false,
        },
      },
      "bare",
    );
    expect(profile.ios?.workspace).toBe("ios/App.xcworkspace");
    expect(profile.ios?.project).toBe("ios/App.xcodeproj");
    expect(profile.ios?.podInstall).toBe(false);
  });

  it("collects iOS metadata overrides into metaOverride (only when present)", () => {
    const withMeta = fromGenericProfile(
      { ios: { distribution: "app-store", bundleIdentifier: "com.acme.app", buildNumber: "42" } },
      "meta",
    );
    expect(withMeta.ios?.metaOverride).toStrictEqual({
      bundleIdentifier: "com.acme.app",
      buildNumber: "42",
    });
    const withoutMeta = fromGenericProfile({ ios: { distribution: "app-store" } }, "nometa");
    expect(withoutMeta.ios?.metaOverride).toBeUndefined();
  });

  it("maps generic Android fields (module/gradleTask) and metadata overrides", () => {
    const profile = fromGenericProfile(
      {
        android: {
          format: "aab",
          distribution: "play-store",
          module: "composeApp",
          gradleTask: "bundleRelease",
          applicationId: "com.acme.app",
          versionCode: "7",
        },
      },
      "kmp",
    );
    expect(profile.android?.module).toBe("composeApp");
    expect(profile.android?.gradleTask).toBe("bundleRelease");
    expect(profile.android?.metaOverride).toStrictEqual({
      applicationId: "com.acme.app",
      versionCode: "7",
    });
  });

  it("threads android.universalApk through, leaving it undefined (= on) by default", () => {
    const optedOut = fromGenericProfile(
      { android: { format: "aab", distribution: "play-store", universalApk: false } },
      "store-no-apk",
    );
    expect(optedOut.android?.universalApk).toBe(false);
    const defaulted = fromGenericProfile({ distribution: "store" }, "store");
    expect(defaulted.android?.universalApk).toBeUndefined();
  });

  it("threads the custom-command block onto customCommand", () => {
    const profile = fromGenericProfile(
      {
        android: { format: "aab", distribution: "play-store" },
        custom: { android: { command: "./build.sh", artifactPath: "**/*.aab" } },
      },
      "custom",
    );
    expect(profile.customCommand?.android?.command).toBe("./build.sh");
    expect(profile.customCommand?.android?.artifactPath).toBe("**/*.aab");
  });

  it("uses the EAS profile's environment when set, and says it did not suggest one", () => {
    const explicit = fromGenericProfile({ environment: "staging", distribution: "internal" }, "qa");
    expect(explicit.environment).toBe("staging");
    expect(explicit.environmentSuggested).toBeUndefined();
  });

  it("suggests an environment the way EAS does when the profile sets none", () => {
    const resolve = (eas: EasBuildProfile) => fromGenericProfile(eas, "p1");
    // Store (the default distribution): production, even for a dev client.
    expect(resolve({}).environment).toBe("production");
    expect(resolve({ distribution: "store", developmentClient: true }).environment).toBe(
      "production",
    );
    // Not store: a dev client pulls development, anything else preview.
    expect(resolve({ distribution: "internal", developmentClient: true }).environment).toBe(
      "development",
    );
    expect(resolve({ distribution: "internal", ios: { simulator: true } }).environment).toBe(
      "preview",
    );
    // Only the shared `distribution` counts, as on EAS.
    expect(resolve({ ios: { distribution: "ad-hoc" } }).environment).toBe("production");
    expect(resolve({ distribution: "internal" }).environmentSuggested).toBe(true);
  });

  it("propagates ios.simulator + ios.scheme + ios.buildConfiguration", () => {
    const profile = fromGenericProfile(
      {
        developmentClient: true,
        ios: { simulator: true, scheme: "Dev", buildConfiguration: "Debug" },
      },
      "sim",
    );
    expect(profile.ios?.simulator).toBe(true);
    expect(profile.ios?.scheme).toBe("Dev");
    expect(profile.ios?.buildConfiguration).toBe("Debug");
  });

  it("propagates android.buildType + flavor + gradleCommand", () => {
    const profile = fromGenericProfile(
      {
        distribution: "store",
        android: {
          buildType: "release",
          flavor: "prod",
          gradleCommand: ":app:bundleProdRelease",
        },
      },
      "prod-android",
    );
    expect(profile.android?.buildType).toBe("release");
    expect(profile.android?.flavor).toBe("prod");
    expect(profile.android?.gradleCommand).toBe(":app:bundleProdRelease");
  });

  it("resolves autoIncrement=true to buildNumber (ios) and versionCode (android)", () => {
    const profile = fromGenericProfile({ distribution: "store", autoIncrement: true }, "p");
    expect(profile.ios?.autoIncrement).toBe("buildNumber");
    expect(profile.android?.autoIncrement).toBe("versionCode");
  });

  it("resolves autoIncrement=version to version on both platforms", () => {
    const profile = fromGenericProfile({ distribution: "store", autoIncrement: "version" }, "p");
    expect(profile.ios?.autoIncrement).toBe("version");
    expect(profile.android?.autoIncrement).toBe("version");
  });

  it("top-level autoIncrement=buildNumber only applies to ios; android stays undefined", () => {
    const profile = fromGenericProfile(
      { distribution: "store", autoIncrement: "buildNumber" },
      "p",
    );
    expect(profile.ios?.autoIncrement).toBe("buildNumber");
    expect(profile.android?.autoIncrement).toBeUndefined();
  });

  it("top-level autoIncrement=versionCode only applies to android; ios stays undefined", () => {
    const profile = fromGenericProfile(
      { distribution: "store", autoIncrement: "versionCode" },
      "p",
    );
    expect(profile.ios?.autoIncrement).toBeUndefined();
    expect(profile.android?.autoIncrement).toBe("versionCode");
  });

  it("platform-scoped autoIncrement overrides top-level", () => {
    const profile = fromGenericProfile(
      {
        distribution: "store",
        autoIncrement: true,
        ios: { autoIncrement: "version" },
        android: { autoIncrement: false },
      },
      "p",
    );
    expect(profile.ios?.autoIncrement).toBe("version");
    expect(profile.android?.autoIncrement).toBeUndefined();
  });

  it("platform-scoped autoIncrement=false disables top-level even when truthy", () => {
    const profile = fromGenericProfile(
      {
        distribution: "store",
        autoIncrement: true,
        ios: { autoIncrement: false },
      },
      "p",
    );
    expect(profile.ios?.autoIncrement).toBeUndefined();
    expect(profile.android?.autoIncrement).toBe("versionCode");
  });
});

// ── readRuntimeVersionMeta ────────────────────────────────────────

describe(readBuildProfile, () => {
  const projectRoot = "/tmp/proj";
  const easJson = {
    build: {
      base: { distribution: "internal" },
      simulator: { extends: "base", ios: { simulator: true } },
      dev: { extends: "base", developmentClient: true },
      store: { extends: "base", distribution: "store" },
      pinned: { extends: "base", environment: "staging" },
      pinnedChild: { extends: "pinned", developmentClient: true },
    },
  };
  const fs = FileSystem.layerNoop({
    readFileString: (filePath: string) =>
      filePath === path.join(projectRoot, "eas.json")
        ? Effect.succeed(JSON.stringify(easJson))
        : Effect.die(new Error(`unexpected read: ${filePath}`)),
  });
  const environmentOf = (name: string) =>
    readBuildProfile(projectRoot, name).pipe(
      Effect.map((profile) => profile.environment),
      Effect.provide(fs),
    );

  it.effect("suggests the environment from the profile after extends", () =>
    Effect.gen(function* () {
      expect(yield* environmentOf("base")).toBe("preview");
      expect(yield* environmentOf("simulator")).toBe("preview");
      expect(yield* environmentOf("dev")).toBe("development");
      expect(yield* environmentOf("store")).toBe("production");
    }),
  );

  it.effect("inherits an explicit environment through extends", () =>
    Effect.gen(function* () {
      expect(yield* environmentOf("pinned")).toBe("staging");
      expect(yield* environmentOf("pinnedChild")).toBe("staging");
    }),
  );
});

describe(readRuntimeVersionMeta, () => {
  it("reads runtime version inputs without native platform sections", () => {
    const config: ExpoConfig = {
      version: "1.0.0",
      runtimeVersion: { policy: "fingerprint" },
    };
    const meta = readRuntimeVersionMeta(config, "ios");
    expect(meta).toStrictEqual({
      platform: "ios",
      appVersion: "1.0.0",
      buildNumber: undefined,
      sdkVersion: undefined,
      rawRuntimeVersion: { policy: "fingerprint" },
    });
  });

  it("reads the per-platform native version and sdkVersion", () => {
    const config: ExpoConfig = {
      version: "1.0.0",
      sdkVersion: "52.0.0",
      runtimeVersion: { policy: "nativeVersion" },
      ios: { bundleIdentifier: "com.example.app", buildNumber: "7" },
      android: { package: "com.example.app", versionCode: 9 },
    };
    expect(readRuntimeVersionMeta(config, "ios")).toStrictEqual({
      platform: "ios",
      appVersion: "1.0.0",
      buildNumber: "7",
      sdkVersion: "52.0.0",
      rawRuntimeVersion: { policy: "nativeVersion" },
    });
    expect(readRuntimeVersionMeta(config, "android")).toStrictEqual({
      platform: "android",
      appVersion: "1.0.0",
      buildNumber: "9",
      sdkVersion: "52.0.0",
      rawRuntimeVersion: { policy: "nativeVersion" },
    });
  });

  it("returns undefined fields when both version and runtimeVersion are missing", () => {
    const meta = readRuntimeVersionMeta({}, "ios");
    expect(meta).toStrictEqual({
      platform: "ios",
      appVersion: undefined,
      buildNumber: undefined,
      sdkVersion: undefined,
      rawRuntimeVersion: undefined,
    });
  });
});

// ── readAppMeta (kept here because it shares fixtures with build profile tests) ──

describe(readAppMeta, () => {
  const fullConfig: ExpoConfig = {
    name: "my-app",
    version: "1.2.0",
    runtimeVersion: { policy: "fingerprint" },
    ios: { bundleIdentifier: "com.example.app" },
    android: { package: "com.example.app" },
  };

  it.effect("reads bundleId, appVersion and rawRuntimeVersion for ios", () =>
    Effect.gen(function* () {
      const meta = yield* readAppMeta(fullConfig, "ios");
      expect(meta.bundleId).toBe("com.example.app");
      expect(meta.appVersion).toBe("1.2.0");
      expect(meta.rawRuntimeVersion).toStrictEqual({ policy: "fingerprint" });
    }),
  );

  it.effect("reads androidPackage for android", () =>
    Effect.gen(function* () {
      const meta = yield* readAppMeta(fullConfig, "android");
      expect(meta.androidPackage).toBe("com.example.app");
    }),
  );

  it.effect("returns string rawRuntimeVersion as-is", () =>
    Effect.gen(function* () {
      const config: ExpoConfig = {
        version: "2.0.0",
        runtimeVersion: "1.2.3",
        ios: { bundleIdentifier: "com.a" },
        android: { package: "com.a" },
      };
      const meta = yield* readAppMeta(config, "ios");
      expect(meta.rawRuntimeVersion).toBe("1.2.3");
    }),
  );

  it.effect("fails when ios section missing for ios platform", () =>
    Effect.gen(function* () {
      const config: ExpoConfig = { version: "1.0.0", android: { package: "com.a" } };
      const exit = yield* readAppMeta(config, "ios").pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(BuildProfileError);
      }
    }),
  );

  it.effect("fails when android section missing for android platform", () =>
    Effect.gen(function* () {
      const config: ExpoConfig = { version: "1.0.0", ios: { bundleIdentifier: "com.a" } };
      const exit = yield* readAppMeta(config, "android").pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.effect("reads iOS buildNumber from ios.buildNumber", () =>
    Effect.gen(function* () {
      const config: ExpoConfig = {
        version: "1.0.0",
        ios: { bundleIdentifier: "com.a", buildNumber: "42" },
        android: { package: "com.a" },
      };
      const meta = yield* readAppMeta(config, "ios");
      expect(meta.buildNumber).toBe("42");
    }),
  );

  it.effect("reads Android buildNumber from android.versionCode (numeric)", () =>
    Effect.gen(function* () {
      const config: ExpoConfig = {
        version: "1.0.0",
        ios: { bundleIdentifier: "com.a" },
        android: { package: "com.a", versionCode: 7 },
      };
      const meta = yield* readAppMeta(config, "android");
      expect(meta.buildNumber).toBe("7");
    }),
  );

  it.effect("buildNumber is undefined when absent", () =>
    Effect.gen(function* () {
      const config: ExpoConfig = {
        version: "1.0.0",
        ios: { bundleIdentifier: "com.a" },
        android: { package: "com.a" },
      };
      const meta = yield* readAppMeta(config, "ios");
      expect(meta.buildNumber).toBeUndefined();
    }),
  );
});
