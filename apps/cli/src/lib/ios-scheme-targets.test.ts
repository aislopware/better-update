import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { readIosNativeMeta } from "./ios-native-meta";
import { discoverSchemeTargets } from "./ios-scheme-targets";
import { fakeTools, scopedTempDir } from "./test-fake-tools";
import { writeScheme, writeXcodeProject } from "./test-pbxproj";
import { discoverSignedTargets, pickMainTarget } from "./xcode-targets";

import type { SchemeTargetsOptions } from "./ios-scheme-targets";
import type { TestTarget } from "./test-pbxproj";

const target = (
  name: string,
  type: string,
  bundleId: string,
  more: Partial<TestTarget> = {},
): TestTarget => ({
  name,
  type,
  ...more,
  settings: { PRODUCT_BUNDLE_IDENTIFIER: bundleId, ...more.settings },
});

/**
 * Two apps in one project. The watch app comes first and has the product type
 * of an iOS app, as Xcode writes it since version 14.
 */
const TARGETS: readonly TestTarget[] = [
  target("Watch", "application", "com.example.app.watch", {
    settings: { SDKROOT: "watchos", MARKETING_VERSION: "0.1" },
    embeds: ["WatchWidget"],
  }),
  target("WatchWidget", "app-extension", "com.example.app.watch.widget"),
  target("Production", "application", "com.example.app", {
    settings: { MARKETING_VERSION: "1.4.2" },
    dependsOn: ["Clip", "Watch"],
    embeds: ["Service"],
  }),
  target("Service", "app-extension", "com.example.app.service"),
  target("Clip", "application.on-demand-install-capable", "com.example.app.clip"),
  target("Staging", "application", "com.example.app.staging", {
    settings: { MARKETING_VERSION: "2.0" },
    dependsOn: ["Stickers"],
  }),
  target("Stickers", "app-extension.messages-sticker-pack", "com.example.app.staging.stickers"),
];

const ALL = TARGETS.map(({ name }) => name).toSorted();
const PRODUCTION = ["Clip", "Production", "Service", "Watch", "WatchWidget"];
const STAGING = ["Staging", "Stickers"];

const discover = (
  options: Partial<SchemeTargetsOptions> & Pick<SchemeTargetsOptions, "iosDir" | "scheme">,
) =>
  discoverSchemeTargets({ configurationName: "Release", ...options }).pipe(
    Effect.map(({ signedTargets, mainTarget }) => ({
      signed: signedTargets.map(({ targetName }) => targetName).toSorted(),
      main: mainTarget?.targetName,
    })),
  );

const withProject = (targets: readonly TestTarget[] = TARGETS) =>
  Effect.gen(function* () {
    const iosDir = yield* scopedTempDir;
    const project = yield* Effect.promise(async () => writeXcodeProject(iosDir, "App", targets));
    return { iosDir, project };
  });

describe(discoverSchemeTargets, () => {
  it.effect("keeps to the app the shared scheme archives, and all that ships in it", () =>
    Effect.gen(function* () {
      const { iosDir, project } = yield* withProject();
      yield* Effect.promise(async () => {
        await writeScheme(project, "Beta", ["Staging"], ["Production"]);
        // A watch app's scheme lists the watch app itself first.
        await writeScheme(project, "Store", ["Watch", "Production"]);
      });
      const scheme = (name: string) => ({ name, containerPath: project });
      expect(yield* discover({ iosDir, scheme: scheme("Beta") })).toStrictEqual({
        signed: STAGING,
        main: "Staging",
      });
      expect(yield* discover({ iosDir, scheme: scheme("Store") })).toStrictEqual({
        signed: PRODUCTION,
        main: "Production",
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("reads a scheme shared by the workspace", () =>
    Effect.gen(function* () {
      const { iosDir } = yield* withProject();
      const containerPath = path.join(iosDir, "App.xcworkspace");
      yield* Effect.promise(async () => writeScheme(containerPath, "Beta", ["Staging"]));
      expect(yield* discover({ iosDir, scheme: { name: "Beta", containerPath } })).toStrictEqual({
        signed: STAGING,
        main: "Staging",
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("takes a scheme without a file for the app of that name", () =>
    Effect.gen(function* () {
      const { iosDir, project } = yield* withProject();
      expect(
        yield* discover({ iosDir, scheme: { name: "Staging", containerPath: project } }),
      ).toStrictEqual({ signed: STAGING, main: "Staging" });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("keeps every target for an unknown scheme, and goes by the bundle id", () =>
    Effect.gen(function* () {
      const { iosDir, project } = yield* withProject();
      const scheme = { name: "Elsewhere", containerPath: project };
      expect(yield* discover({ iosDir, scheme })).toStrictEqual({
        signed: ALL,
        main: "Production",
      });
      expect(
        yield* discover({ iosDir, scheme, bundleId: "com.example.app.staging" }),
      ).toStrictEqual({ signed: ALL, main: "Staging" });
      expect(yield* discover({ iosDir, scheme, bundleId: "com.example.app.watch" })).toStrictEqual({
        signed: ALL,
        main: "Production",
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("resolves a bundle id that holds a variable, and picks the app by it", () =>
    Effect.gen(function* () {
      const { iosDir, project } = yield* withProject([
        target("App", "application", "org.example.$(PRODUCT_NAME:rfc1034identifier)", {
          embeds: ["Service"],
        }),
        target("Service", "app-extension", "com.example.app.service"),
        target("Beta", "application", `\${APP_ID}`),
      ]);
      const settings = (name: string, bundleId: string) => ({
        target: name,
        buildSettings: { PRODUCT_BUNDLE_IDENTIFIER: bundleId },
      });
      const tools = yield* fakeTools({
        xcodebuild: 'echo "$APP_ID $*" > "$TOOL_DIR/call"; cat "$TOOL_DIR/settings"',
      });
      yield* Effect.promise(async () =>
        writeFile(
          path.join(tools, "settings"),
          JSON.stringify([
            settings("App", "org.example.App"),
            settings("Beta", "com.example.beta"),
          ]),
        ),
      );
      const { signedTargets, mainTarget } = yield* discoverSchemeTargets({
        iosDir,
        configurationName: "Release",
        scheme: undefined,
        bundleId: "com.example.beta",
        env: { APP_ID: "com.example.beta" },
      });
      expect(signedTargets.map(({ bundleId }) => bundleId)).toStrictEqual([
        "org.example.App",
        "com.example.app.service",
        "com.example.beta",
      ]);
      expect(mainTarget?.targetName).toBe("Beta");
      const call = yield* Effect.promise(async () => readFile(path.join(tools, "call"), "utf8"));
      expect(call.trim()).toBe(
        `com.example.beta -project ${project} -target App -target Beta -configuration Release -showBuildSettings -json`,
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each<readonly [string, string, string]>([
    ["xcodebuild fails", "echo 'cannot open the project' >&2; exit 65", "cannot open the project"],
    [
      "the variable has no value",
      `echo '[{"target":"App","buildSettings":{"PRODUCT_BUNDLE_IDENTIFIER":""}}]'`,
      "reports no value",
    ],
  ])("fails with the bundle id as written when %s", ([, xcodebuild, reason]) =>
    Effect.gen(function* () {
      const { iosDir } = yield* withProject([target("App", "application", "$(APP_ID)")]);
      yield* fakeTools({ xcodebuild });
      const error = yield* Effect.flip(discover({ iosDir, scheme: undefined }));
      expect(error.message).toContain('of target "App" is $(APP_ID)');
      expect(error.message).toContain(reason);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("does not ask an unrelated target for a bundle id", () =>
    Effect.gen(function* () {
      const { iosDir, project } = yield* withProject([
        { name: "Demo", type: "application", settings: {} },
        ...TARGETS,
      ]);
      expect(
        yield* discover({ iosDir, scheme: { name: "Staging", containerPath: project } }),
      ).toStrictEqual({ signed: STAGING, main: "Staging" });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("reads the project it is given rather than the first in the directory", () =>
    Effect.gen(function* () {
      const { iosDir } = yield* withProject();
      const projectPath = yield* Effect.promise(async () =>
        writeXcodeProject(iosDir, "Other", [target("Other", "application", "com.example.other")]),
      );
      expect(
        yield* discover({
          iosDir,
          projectPath,
          scheme: { name: "Other", containerPath: projectPath },
        }),
      ).toStrictEqual({ signed: ["Other"], main: "Other" });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe(discoverSignedTargets, () => {
  it.effect("signs App Clips, watch apps, iMessage and ExtensionKit targets", () =>
    Effect.gen(function* () {
      const types = [
        "application",
        "application.messages",
        "application.on-demand-install-capable",
        "application.watchapp2",
        "application.watchapp2-container",
        "app-extension.intents-service",
        "app-extension.messages",
        "app-extension.messages-sticker-pack",
        "extensionkit-extension",
        "watchkit2-extension",
      ];
      const { iosDir } = yield* withProject([
        target("Lib", "library.static", "com.example.lib"),
        ...types.map((type, index) => target(`T${String(index)}`, type, `com.example.t${index}`)),
      ]);
      const found = yield* discoverSignedTargets({ iosDir, configurationName: "Release" });
      expect(found.map(({ productType }) => productType)).toStrictEqual(
        types.map((type) => `com.apple.product-type.${type}`),
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe(pickMainTarget, () => {
  const mainOf = (targets: readonly TestTarget[]) =>
    Effect.gen(function* () {
      const { iosDir } = yield* withProject(targets);
      const found = yield* discoverSignedTargets({ iosDir, configurationName: "Release" });
      return pickMainTarget(found)?.targetName;
    });
  const clip = target("Clip", "application.on-demand-install-capable", "com.example.app.clip");
  const app = target("App", "application", "com.example.app");

  it.effect.each<readonly [string, Readonly<Record<string, string>>]>([
    ["its SDK", { SDKROOT: "watchos" }],
    ["its platforms", { SDKROOT: "auto", SUPPORTED_PLATFORMS: "watchsimulator watchos" }],
    ["its deployment target", { WATCHOS_DEPLOYMENT_TARGET: "10.0" }],
  ])("passes over a watch app known by %s", ([, settings]) =>
    Effect.gen(function* () {
      const watch = target("Watch", "application", "com.example.app.watch", { settings });
      expect(yield* mainOf([watch, clip, app])).toBe("App");
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("takes the container of an app that is only a watch app", () =>
    Effect.gen(function* () {
      const watch = target("Watch", "application", "com.example.app.watch", {
        settings: { SDKROOT: "watchos" },
      });
      const container = target("Container", "application.watchapp2-container", "com.example.app");
      expect(yield* mainOf([watch, container])).toBe("Container");
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("keeps an iOS app that also runs on the watch", () =>
    Effect.gen(function* () {
      const both = target("Both", "application", "com.example.both", {
        settings: { SUPPORTED_PLATFORMS: "iphoneos iphonesimulator watchos" },
      });
      expect(yield* mainOf([both, app])).toBe("Both");
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe(readIosNativeMeta, () => {
  it.effect("reads the app the scheme builds, never the watch app before it", () =>
    Effect.gen(function* () {
      const { iosDir, project } = yield* withProject();
      const read = (scheme: SchemeTargetsOptions["scheme"]) =>
        readIosNativeMeta({ iosDir, configurationName: "Release", scheme });
      expect(yield* read(undefined)).toStrictEqual({
        bundleId: "com.example.app",
        marketingVersion: "1.4.2",
      });
      expect(yield* read({ name: "Staging", containerPath: project })).toMatchObject({
        bundleId: "com.example.app.staging",
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
