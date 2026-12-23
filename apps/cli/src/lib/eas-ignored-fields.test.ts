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

  it("reports values that are not accepted, and what is", () => {
    const profile = {
      distribution: "Internal",
      credentialsSource: "Local",
      autoIncrement: "buildnumber",
      env: { FLAG: true, COUNT: 5, API_URL: "x", ID: 2 ** 60, LIST: ["hidden"] },
      ios: { distribution: "adhoc", simulator: "true", buildNumber: 7 },
      android: { buildType: "APK", versionCode: 7 },
      macos: { notarize: "false", artifact: "DMG", futureKey: 1 },
      windows: { arch: ["x64", "x86"] },
      linux: { arch: "arm64", appName: 5 },
      custom: "./build.sh",
    };
    const fields = findIgnoredEasFields({ build: { app: profile } }, "app");
    const inEnv = expect.stringContaining("put the value in quotes");
    expect(Object.fromEntries(fields.map((field) => [field.path, field.hint]))).toStrictEqual({
      distribution: '"Internal" is not accepted, use "internal" or "store"',
      credentialsSource: '"Local" is not accepted, use "remote" or "local"',
      autoIncrement:
        '"buildnumber" is not accepted, use true, false, "buildNumber", "versionCode", or "version"',
      custom: '"./build.sh" is not accepted, use an object',
      "env.ID": inEnv,
      "env.LIST": inEnv,
      "ios.distribution":
        '"adhoc" is not accepted, use "app-store", "ad-hoc", "development", or "enterprise"',
      "ios.simulator": '"true" is not accepted, use true or false, without quotes',
      "android.buildType": '"APK" is not accepted, use "debug", "release", "apk", or "app-bundle"',
      "macos.notarize": '"false" is not accepted, use true or false, without quotes',
      "macos.artifact": '"DMG" is not accepted, use "dmg", "zip", "pkg", or "tar.gz"',
      "windows.arch":
        '["x64","x86"] is not accepted, use "x64", "arm64", "ia32", or "armv7l", alone or in a list',
      "linux.appName": "5 is not accepted, use a string",
    });
  });

  it("reports values of a custom command that are not accepted", () => {
    const custom = {
      ios: "./build.sh",
      macos: { command: ["make"], cwd: "app", env: { CI: true, ID: 2 ** 60 } },
      windows: { command: "build.cmd", artifactPath: "out/*.exe" },
    };
    const fields = findIgnoredEasFields({ build: { app: { custom } } }, "app");
    expect(Object.fromEntries(fields.map((field) => [field.path, field.hint]))).toStrictEqual({
      "custom.ios": '"./build.sh" is not accepted, use an object',
      "custom.macos.command": '["make"] is not accepted, use a string',
      "custom.macos.env.ID": expect.stringContaining("put the value in quotes"),
    });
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
