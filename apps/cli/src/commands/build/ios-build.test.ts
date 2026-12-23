import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { quietServices, scopedTempDir } from "../../lib/test-fake-tools";
import { writeXcodeProject } from "../../lib/test-pbxproj";
import { AppleAuth } from "../../services/apple-auth";
import { runIosBuild } from "./ios";

import type { acquireKeychain } from "../../lib/ios-keychain";
import type { validateIosBuild } from "../../lib/post-build-validation";
import type { RunIosBuildInput } from "./ios-build-credentials";
import type { runStep, RunStepCommand } from "./run-step";

const dirs = vi.hoisted(() => ({ mobileDevice: "", userData: "" }));
const steps = vi.hoisted((): RunStepCommand[] => []);
const validated = vi.hoisted((): unknown[] => []);

// The account's own profile directories, which a test must not touch.
vi.mock(import("../../lib/xcode-profile-dirs"), () => ({ xcodeProfileDirectories: () => dirs }));

// Stands in for xcodebuild and a custom command: the export, or any custom
// command, leaves an `.ipa` behind.
vi.mock(import("./run-step"), async (importOriginal) => ({
  ...(await importOriginal()),
  runStep: ((step) =>
    Effect.promise(async () => {
      steps.push(step);
      const exportAt = step.args.indexOf("-exportPath");
      const output =
        step.command === "sh" ? path.join(step.cwd, "build") : (step.args[exportAt + 1] ?? "");
      if (step.command === "sh" || exportAt !== -1) {
        await mkdir(output, { recursive: true });
        await writeFile(path.join(output, "App.ipa"), "ipa");
      }
    })) satisfies typeof runStep,
}));

vi.mock(import("../../lib/ios-keychain"), async (importOriginal) => ({
  ...(await importOriginal()),
  acquireKeychain: (() =>
    Effect.succeed({
      keychainPath: "/nonexistent/build.keychain-db",
      signingIdentity: "Apple Distribution: Example Corp (ABCDE12345)",
      signingIdentityHash: createHash("sha1").update("certificate").digest("hex").toUpperCase(),
    })) as unknown as typeof acquireKeychain,
}));

vi.mock(import("../../lib/post-build-validation"), async (importOriginal) => ({
  ...(await importOriginal()),
  validateIosBuild: ((params) =>
    Effect.sync(() => {
      validated.push(params.expectedTargets.map((target) => target.bundleId));
      return { passed: true, warnings: [] };
    })) satisfies typeof validateIosBuild,
}));

const profile = (bundleId: string, certificate = "certificate") => `<?xml version="1.0"?>
<plist version="1.0"><dict>
<key>UUID</key><string>uuid-${bundleId}</string>
<key>Name</key><string>Profile ${bundleId}</string>
<key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
<key>DeveloperCertificates</key><array><data>${Buffer.from(certificate).toString("base64")}</data></array>
</dict></plist>`;

const app = (name: string, bundleId: string, extra: Readonly<Record<string, string>> = {}) => ({
  name,
  type: "application",
  settings: { PRODUCT_BUNDLE_IDENTIFIER: bundleId, SDKROOT: "iphoneos", ...extra },
});

/**
 * Two apps in `iosApp/`, one with a widget, beside an unrelated `ios/` project;
 * credentials.json covers the first app and its widget only.
 */
const makeProject = (widgetCertificate?: string) =>
  Effect.gen(function* () {
    const projectRoot = yield* scopedTempDir;
    dirs.mobileDevice = path.join(projectRoot, "profiles");
    dirs.userData = dirs.mobileDevice;
    steps.length = 0;
    validated.length = 0;
    yield* Effect.promise(async () => {
      await writeXcodeProject(path.join(projectRoot, "ios"), "Old", [
        app("Old", "com.example.old"),
      ]);
      await writeXcodeProject(path.join(projectRoot, "iosApp"), "App", [
        app("Staging", "com.example.staging"),
        { ...app("App", "com.example.app"), dependsOn: ["Widget"], embeds: ["Widget"] },
        { ...app("Widget", "com.example.app.widget"), type: "app-extension" },
      ]);
      await writeFile(path.join(projectRoot, "signing.p12"), "p12");
      await writeFile(path.join(projectRoot, "app.mobileprovision"), profile("com.example.app"));
      await writeFile(
        path.join(projectRoot, "widget.mobileprovision"),
        profile("com.example.app.widget", widgetCertificate),
      );
      await writeFile(
        path.join(projectRoot, "credentials.json"),
        JSON.stringify({
          ios: {
            distributionCertificate: { path: "signing.p12", password: "example" },
            provisioningProfilePath: "app.mobileprovision",
            additionalProvisioningProfiles: [
              { bundleIdentifier: "com.example.app.widget", path: "widget.mobileprovision" },
            ],
          },
        }),
      );
      await mkdir(path.join(projectRoot, ".tmp"));
    });
    return projectRoot;
  });

const build = (projectRoot: string, overrides: Partial<RunIosBuildInput>) =>
  runIosBuild({
    // Local credentials keep the build off the API.
    api: {} as unknown as RunIosBuildInput["api"],
    tempDir: path.join(projectRoot, ".tmp"),
    projectRoot,
    iosProfile: { distribution: "app-store", project: "iosApp/App.xcodeproj" },
    bundleId: "com.example.app",
    envVars: {},
    projectId: "project-1",
    credentialsSource: "local",
    skipCredentials: false,
    strategy: "xcode",
    packageManager: "bun",
    rawOutput: true,
    ...overrides,
  });

const testLayer = Layer.mergeAll(
  quietServices,
  // Local credentials never sign in to Apple.
  Layer.mock(AppleAuth, {
    buildRequestContext: vi.fn<AppleAuth["Service"]["buildRequestContext"]>(),
  }),
);

describe(runIosBuild, () => {
  it.effect("signs the scheme's app and its widget in the project the profile names", () =>
    Effect.gen(function* () {
      const projectRoot = yield* makeProject();
      yield* build(projectRoot, {});

      const iosDir = path.join(projectRoot, "iosApp");
      expect(steps.map((step) => step.cwd)).toStrictEqual([iosDir, iosDir]);
      expect(validated).toStrictEqual([["com.example.app", "com.example.app.widget"]]);

      const [signed, untouched] = yield* Effect.promise(async () =>
        Promise.all(
          ["iosApp/App", "ios/Old"].map(async (project) =>
            readFile(path.join(projectRoot, `${project}.xcodeproj`, "project.pbxproj"), "utf8"),
          ),
        ),
      );
      expect(signed?.match(/PROVISIONING_PROFILE_SPECIFIER = "[^"]*"/gu)).toStrictEqual([
        'PROVISIONING_PROFILE_SPECIFIER = "Profile com.example.app"',
        'PROVISIONING_PROFILE_SPECIFIER = "Profile com.example.app.widget"',
      ]);
      expect(untouched).not.toContain("PROVISIONING_PROFILE_SPECIFIER");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("installs the pods and sets the channel of the ios/ below a root workspace", () =>
    Effect.gen(function* () {
      const projectRoot = yield* makeProject();
      const iosDir = path.join(projectRoot, "ios");
      const plist = path.join(iosDir, "App", "Supporting", "Expo.plist");
      yield* Effect.promise(async () => {
        await writeXcodeProject(iosDir, "Old", [
          { ...app("App", "com.example.app"), dependsOn: ["Widget"], embeds: ["Widget"] },
          { ...app("Widget", "com.example.app.widget"), type: "app-extension" },
        ]);
        await writeFile(path.join(iosDir, "Podfile"), "");
        await mkdir(path.dirname(plist), { recursive: true });
        await writeFile(plist, '<?xml version="1.0"?><plist version="1.0"><dict></dict></plist>');
      });
      yield* build(projectRoot, {
        iosProfile: { distribution: "app-store", workspace: "App.xcworkspace" },
        updateChannel: "preview",
      });

      expect(steps.map((step) => [step.command, step.cwd])).toStrictEqual([
        ["pod", iosDir],
        ["xcodebuild", iosDir],
        ["xcodebuild", iosDir],
      ]);
      expect(yield* Effect.promise(async () => readFile(plist, "utf8"))).toContain("preview");
      expect(validated).toStrictEqual([["com.example.app", "com.example.app.widget"]]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("stops before the archive when a profile lacks the signing certificate", () =>
    Effect.gen(function* () {
      const projectRoot = yield* makeProject("another certificate");
      const error = yield* Effect.flip(build(projectRoot, {}));
      expect(error).toMatchObject({
        _tag: "MissingCredentialsError",
        message: expect.stringContaining("com.example.app.widget"),
      });
      expect(steps).toStrictEqual([]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect.each([
    { name: "hands a custom command its credentials", skipCredentials: false, named: 3 },
    { name: "hands a custom command that signs nothing none", skipCredentials: true, named: 0 },
  ])("$name", ({ skipCredentials, named }) =>
    Effect.gen(function* () {
      const projectRoot = yield* makeProject();
      yield* build(projectRoot, {
        strategy: "custom",
        customCommand: { command: "make ipa", artifactPath: "build/*.ipa" },
        // The server cannot be asked for them either: `api` answers nothing.
        credentialsSource: skipCredentials ? "remote" : "local",
        skipCredentials,
      });
      const [step] = steps;
      expect(
        Object.keys(step?.env ?? {}).filter((key) => key.startsWith("BETTER_UPDATE_IOS_")),
      ).toHaveLength(named);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
