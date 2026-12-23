import { writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Console, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { scopedTempDir } from "../../lib/test-fake-tools";
import { writeXcodeProject } from "../../lib/test-pbxproj";
import { testCommandServices } from "../../lib/test-vault";
import { AppleAuth } from "../../services/apple-auth";
import { AuthStore } from "../../services/auth-store";
import { ConfigStore } from "../../services/config-store";
import { configureCommand } from "./configure";

import type { ensureIosCredentials } from "../../application/credentials-interactive";
import type { showIosBinding } from "../../application/credentials-rebind";
import type { ApiClient } from "../../services/api-client";

const configured = vi.hoisted((): string[] => []);

// Which bundles the command sets up is what matters here, not the setup itself.
vi.mock(import("../../application/credentials-interactive"), async (importOriginal) => ({
  ...(await importOriginal()),
  ensureIosCredentials: ((_api, input) =>
    Effect.sync(() => {
      configured.push(input.bundleIdentifier);
    })) as typeof ensureIosCredentials,
}));

vi.mock(import("../../application/credentials-rebind"), async (importOriginal) => ({
  ...(await importOriginal()),
  showIosBinding: (() => Effect.void) as typeof showIosBinding,
}));

const app = (name: string, bundleId: string) => ({
  name,
  type: "application",
  settings: { PRODUCT_BUNDLE_IDENTIFIER: bundleId, SDKROOT: "iphoneos" },
});

/** Run the command in a project with `files` and return the bundles it set up and its output. */
const run = (
  args: readonly string[],
  options: { readonly files: (projectRoot: string) => Promise<void>; readonly api?: object },
) =>
  Effect.gen(function* () {
    configured.length = 0;
    const output: string[] = [];
    const collect = (line?: unknown) => {
      output.push(String(line));
    };
    const projectRoot = yield* scopedTempDir;
    yield* Effect.promise(async () => options.files(projectRoot));
    yield* Command.runWith(configureCommand, { version: "0.0.0" })(args).pipe(
      Effect.provide(
        Layer.mergeAll(
          testCommandServices({
            projectRoot,
            api: { ...options.api } as unknown as ApiClient,
            privateKey: "",
          }),
          Layer.mock(AppleAuth, {
            buildRequestContext: vi.fn<AppleAuth["Service"]["buildRequestContext"]>(),
          }),
          Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
          Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
          FetchHttpClient.layer,
        ),
      ),
      Effect.provideService(Console.Console, {
        ...globalThis.console,
        log: collect,
        error: collect,
      }),
    );
    return { bundles: [...configured], output: output.join("\n") };
  }).pipe(Effect.scoped);

const writeEasJson = async (projectRoot: string, build: Readonly<Record<string, unknown>>) =>
  writeFile(path.join(projectRoot, "eas.json"), JSON.stringify({ projectId: "project-1", build }));

/** `Other` and `App` side by side in `iosApp/`, beside an unrelated `ios/`. */
const configure = (build: Readonly<Record<string, unknown>>) =>
  run(["--platform", "ios"], {
    files: async (projectRoot) => {
      await writeXcodeProject(path.join(projectRoot, "ios"), "Old", [
        app("Old", "com.example.old"),
      ]);
      await writeXcodeProject(path.join(projectRoot, "iosApp"), "App", [
        // Listed first, but the app is set up first: it decides the certificate.
        { ...app("Widget", "com.example.app.widget"), type: "app-extension" },
        app("App", "com.example.app"),
      ]);
      await writeXcodeProject(path.join(projectRoot, "iosApp"), "Other", [
        app("Other", "com.example.other"),
      ]);
      await writeXcodeProject(path.join(projectRoot, "iosApp"), "Another", [
        app("Another", "com.example.another"),
      ]);
      await writeEasJson(projectRoot, build);
    },
  });

const workspace = "App.xcworkspace";
const project = "iosApp/App.xcodeproj";
const APP_BUNDLES = ["com.example.app", "com.example.app.widget"];

describe("credentials configure --platform ios", () => {
  it.effect.each([
    {
      name: "reads the project named next to a workspace in another directory",
      build: { production: { ios: { workspace, project } } },
      bundles: APP_BUNDLES,
    },
    {
      name: "reads the named project, not another one in its directory",
      build: { production: { ios: { project: "iosApp/Other.xcodeproj" } } },
      bundles: ["com.example.other"],
    },
    {
      name: "takes profiles that name one project, by inheritance or not, as agreeing",
      build: {
        base: { ios: { project } },
        production: { extends: "base", ios: { workspace } },
        preview: { ios: { simulator: true } },
      },
      bundles: APP_BUNDLES,
    },
    {
      name: "falls back to ios/ when the profiles name different projects",
      build: {
        production: { ios: { project } },
        preview: { ios: { project: "iosApp/Other.xcodeproj" } },
      },
      bundles: ["com.example.old"],
    },
  ])("$name", ({ build, bundles }) =>
    Effect.gen(function* () {
      expect((yield* configure(build)).bundles).toStrictEqual(bundles);
    }),
  );

  describe("without a project it can read targets from", () => {
    const DIFFERENT = "build profiles name different iOS projects";
    const disagreeing = {
      production: { ios: { project: "one/App.xcodeproj" } },
      preview: { ios: { project: "two/App.xcodeproj" } },
    };
    const configureWithout = (build: Readonly<Record<string, unknown>>, expo: boolean) =>
      run(["--platform", "ios", "--distribution", "app-store"], {
        files: async (projectRoot) => {
          await writeEasJson(projectRoot, build);
          if (expo) {
            const config = {
              name: "App",
              slug: "app",
              ios: { bundleIdentifier: "com.example.app" },
            };
            await writeFile(path.join(projectRoot, "app.json"), JSON.stringify({ expo: config }));
            await writeFile(
              path.join(projectRoot, "package.json"),
              JSON.stringify({ name: "app" }),
            );
          }
        },
      });

    it.effect.each([
      ["an Expo app", true, ["com.example.app"]],
      ["a native app", false, []],
    ] as const)("says that the profiles disagree in %s", ([, expo, bundles]) =>
      Effect.gen(function* () {
        const result = yield* configureWithout(disagreeing, expo);
        expect(result.output).toContain(DIFFERENT);
        expect(result.output).toContain("--bundle <id> --distribution app-store");
        expect(result.output).not.toContain("expo prebuild");
        expect(result.bundles).toStrictEqual(bundles);
      }),
    );

    it.effect("still points an app without native code to expo prebuild", () =>
      Effect.gen(function* () {
        const { output } = yield* configureWithout({ production: {} }, true);
        expect(output).toContain("expo prebuild");
        expect(output).not.toContain(DIFFERENT);
      }),
    );
  });
});

describe("the hint for a binding that does not exist yet", () => {
  const IOS = "--platform ios --bundle com.example.app.widget --distribution app-store";
  const ANDROID = "--platform android --android-package com.example.app";
  const list = (items: readonly object[]) => ({ list: () => Effect.succeed({ items }) });
  const registered = [{ id: "app-1", packageName: "com.example.app" }];

  it.effect.each([
    { args: `${IOS} --rebind`, wanted: IOS, apps: [] },
    { args: `${IOS} --bind-push-key key-1`, wanted: IOS, apps: [] },
    { args: `${ANDROID} --rebind`, wanted: ANDROID, apps: [] },
    { args: `${ANDROID} --bind-fcm-gsa gsa-1`, wanted: ANDROID, apps: [] },
    { args: `${ANDROID} --bind-fcm-gsa gsa-1`, wanted: ANDROID, apps: registered },
  ])("names what $args asked for", ({ args, wanted, apps }) =>
    Effect.gen(function* () {
      const { output } = yield* run(args.split(" "), {
        files: async (projectRoot) => writeEasJson(projectRoot, {}),
        api: {
          iosBundleConfigurations: list([]),
          androidApplicationIdentifiers: list(apps),
          androidBuildCredentials: list([]),
        },
      });
      expect(output).toContain(`\`better-update credentials configure ${wanted}\``);
    }),
  );
});
