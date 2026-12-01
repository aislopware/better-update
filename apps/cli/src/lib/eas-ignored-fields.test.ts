import { findIgnoredEasFields } from "./eas-ignored-fields";

const paths = (root: Record<string, unknown>, profile: string) =>
  findIgnoredEasFields(root, profile).map((field) => field.path);

describe(findIgnoredEasFields, () => {
  it("reports EAS-only settings from the profile and the profiles it extends", () => {
    const root = {
      cli: { version: ">= 16.0.0", appVersionSource: "remote" },
      build: {
        base: { bun: "1.3.10", node: "22.0.0" },
        staging: {
          extends: "base",
          distribution: "store",
          channel: "staging",
          ios: { image: "macos-sequoia-15.6-xcode-26.2", simulator: false },
          android: { resourceClass: "large", buildType: "apk" },
        },
      },
    };
    expect(paths(root, "staging")).toStrictEqual([
      "ios.image",
      "android.resourceClass",
      "bun",
      "node",
      "cli.appVersionSource",
    ]);
  });

  it("explains why each one is ignored", () => {
    const fields = findIgnoredEasFields(
      { build: { app: { bun: "1.3.10", ios: { image: "x" }, cache: { key: "k" } } } },
      "app",
    );
    expect(Object.fromEntries(fields.map((field) => [field.path, field.hint]))).toStrictEqual({
      bun: "the build uses the tool versions installed on this machine",
      cache: "not supported by better-update",
      "ios.image": "the build runs on this machine, not on an EAS worker",
    });
  });

  it("reports nothing for a profile made only of fields the CLI reads", () => {
    const root = {
      cli: { version: ">= 16.0.0", appVersionSource: "local" },
      build: {
        everything: {
          developmentClient: false,
          distribution: "internal",
          channel: "preview",
          environment: "preview",
          env: { API_URL: "https://example.com" },
          credentialsSource: "remote",
          autoIncrement: true,
          withoutCredentials: false,
          ios: {
            distribution: "ad-hoc",
            buildConfiguration: "Release",
            scheme: "App",
            simulator: false,
            enterpriseProvisioning: "adhoc",
            autoIncrement: "buildNumber",
            workspace: "ios/App.xcworkspace",
            project: "ios/App.xcodeproj",
            podInstall: true,
            bundleIdentifier: "com.example.app",
            version: "1.0.0",
            buildNumber: "1",
          },
          android: {
            buildType: "release",
            flavor: "prod",
            gradleCommand: ":app:assembleRelease",
            format: "apk",
            distribution: "direct",
            universalApk: true,
            autoIncrement: "versionCode",
            module: "app",
            gradleTask: "assembleRelease",
            applicationId: "com.example.app",
            version: "1.0.0",
            versionCode: "1",
          },
          macos: { artifact: "dmg" },
          custom: { ios: { command: "./build.sh" } },
        },
      },
    };
    expect(findIgnoredEasFields(root, "everything")).toStrictEqual([]);
  });

  it("reports a field once when several profiles in the chain set it", () => {
    const root = { build: { base: { node: "20" }, app: { extends: "base", node: "22" } } };
    expect(paths(root, "app")).toStrictEqual(["node"]);
  });

  it("survives an extends cycle and a missing profile", () => {
    const cycle = {
      build: { one: { extends: "two", bun: "1" }, two: { extends: "one" } },
    };
    expect(paths(cycle, "one")).toStrictEqual(["bun"]);
    expect(paths({ build: {} }, "missing")).toStrictEqual([]);
    expect(paths({}, "missing")).toStrictEqual([]);
  });
});
