import { execFileSync, spawnSync } from "node:child_process";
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
import process from "node:process";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { AuthRequiredError, PartialCompletionError } from "../lib/exit-codes";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { makeOutputModeLayer } from "../lib/output-mode";
import { retryOnceAfterLogin } from "../lib/run-command";
import { ApiClientService } from "../services/api-client";
import { AppleAuth } from "../services/apple-auth";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { PresignedUploadClient } from "../services/presigned-upload";
import { runBuildWorkflow } from "./build-workflow";

import type { ApiClient } from "../services/api-client";

// The pty runner needs the Bun runtime, which these tests do not run on.
vi.mock(import("../lib/pty-runner"), async (importOriginal) => ({
  ...(await importOriginal()),
  runInPty: (input) =>
    Effect.sync(
      () =>
        spawnSync(input.command, [...input.args], { cwd: input.cwd, env: input.env }).status ?? 1,
    ),
}));

/**
 * Stands in for `bunx @expo/fingerprint`: the hash names the tree and the env it
 * saw. Leaves `bunx.log` beside the project when it was started at all.
 */
const FAKE_BUNX = `#!/bin/sh
echo "$*" >> "$HOME/bunx.log"
printf '{"hash":"%s/%s/%s","sources":[]}' "$(cat native.txt)" "$API_URL" "$BETTER_UPDATE_BUILD_PLATFORM"
`;

const setupProject = (profile: Record<string, unknown>) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "build-fingerprint-")));
  const dir = path.join(root, "app");
  const bin = path.join(root, "bin");
  mkdirSync(dir);
  mkdirSync(bin);
  writeFileSync(path.join(bin, "bunx"), FAKE_BUNX, { mode: 0o755 });
  const files = {
    "native.txt": "tree-at-start",
    "package.json": { name: "fixture", dependencies: { "expo-updates": "~58.0.0" } },
    "app.json": { expo: { name: "Fixture", slug: "fixture", runtimeVersion: "1.0.0" } },
    "eas.json": {
      projectId: "proj_example",
      projectType: "bare",
      build: { production: { environment: "production", ...profile } },
    },
  };
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(
      path.join(dir, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  return { root, dir, bin };
};

/** An Android build that only writes its artifact, after `command` ran. */
const androidProfile = (command: string) => ({
  channel: "production",
  env: { API_URL: "https://api.example.com", BETTER_UPDATE_INSTALL_SCOPE: "none" },
  withoutCredentials: true,
  android: {
    format: "apk",
    distribution: "direct",
    applicationId: "com.example.app",
    versionCode: 7,
  },
  custom: {
    android: {
      command: `${command} && printf apk > app.apk`,
      artifactPath: "app.apk",
      env: { USER_TREE: "__USER_TREE__" },
    },
  },
});

const runBuild = (
  project: ReturnType<typeof setupProject>,
  platform: "android" | undefined,
  {
    noUpload = false,
    output,
    refusal,
    env: extraEnv = {},
  }: {
    readonly noUpload?: boolean;
    readonly output?: string;
    /** What the server answers when the build is reserved. */
    readonly refusal?: AuthRequiredError;
    /** Variables of the shell the build was started from. */
    readonly env?: Readonly<Record<string, string>>;
  } = {},
) => {
  const reserved: Record<string, unknown>[] = [];
  const api = {
    "env-vars": { export: () => Effect.succeed({ items: [] }) },
    builds: {
      reserve: ({ payload }: { readonly payload: Record<string, unknown> }) =>
        Effect.gen(function* () {
          if (refusal !== undefined) {
            return yield* refusal;
          }
          reserved.push(payload);
          return {
            id: "build_1",
            uploadMode: "single",
            uploadUrl: "https://example.com/upload",
            uploadExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            uploadHeaders: {},
          };
        }),
      complete: () => Effect.succeed({ id: "build_1", status: "ready", artifact: {} }),
    },
  } as unknown as ApiClient;
  const env = {
    PATH: `${project.bin}:${process.env["PATH"] ?? ""}`,
    HOME: project.root,
    ...extraEnv,
  };
  return runBuildWorkflow({
    platform,
    profileName: "production",
    message: undefined,
    noUpload,
    allowDirty: true,
    ...(output === undefined ? {} : { output }),
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        makeInteractiveModeLayer(false),
        makeOutputModeLayer(true),
        DeviceUnlockMemoLive,
        Layer.succeed(ApiClientService, {
          get: Effect.succeed(api),
        } as unknown as typeof ApiClientService.Service),
        Layer.succeed(AppleAuth, {} as never),
        Layer.succeed(ConfigStore, {
          getBaseUrl: Effect.succeed("https://api.example.com"),
          getWebUrl: Effect.succeed("https://example.com"),
          getAssetCdnUrl: Effect.succeed("https://cdn.example.com"),
        }),
        Layer.succeed(CliRuntime, {
          argv: [],
          platform: process.platform,
          cwd: Effect.succeed(project.dir),
          getEnv: () => Effect.sync((): string | undefined => undefined),
          homeDirectory: Effect.succeed(project.root),
          userName: Effect.succeed("test"),
          commandEnvironment: (overrides) => Effect.succeed({ ...env, ...overrides }),
          setExitCode: () => Effect.void,
        }),
        Layer.succeed(IdentityStore, {
          load: Effect.sync(() => null),
          save: () => Effect.void,
          clear: Effect.void,
        }),
        Layer.succeed(PresignedUploadClient, { putToPresignedUrl: () => Effect.void }),
      ),
    ),
    Effect.map(() => reserved),
  );
};

describe(runBuildWorkflow, () => {
  it.effect(
    "records the fingerprint of the tree it staged, computed with the build's variables",
    () =>
      Effect.gen(function* () {
        // The user goes on editing their own tree while the native build runs.
        const project = setupProject(
          androidProfile(`printf tree-edited-later > "$USER_TREE/native.txt"`),
        );
        const easJson = path.join(project.dir, "eas.json");
        writeFileSync(easJson, readFileSync(easJson, "utf8").replace("__USER_TREE__", project.dir));
        yield* Effect.gen(function* () {
          const [reserved] = yield* runBuild(project, "android");
          expect(readFileSync(path.join(project.dir, "native.txt"), "utf8")).toBe(
            "tree-edited-later",
          );
          expect(existsSync(path.join(project.root, "bunx.log"))).toBe(true);
          expect(reserved?.["fingerprintHash"]).toBe(
            "tree-at-start/https://api.example.com/android",
          );
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              rmSync(project.root, { recursive: true, force: true });
            }),
          ),
        );
      }),
    60_000,
  );

  it.effect(
    "computes no fingerprint for a build that records none",
    () =>
      Effect.gen(function* () {
        const project = setupProject(androidProfile("true"));
        yield* Effect.gen(function* () {
          const reserved = yield* runBuild(project, "android", { noUpload: true });
          expect(reserved).toStrictEqual([]);
          expect(existsSync(path.join(project.root, "bunx.log"))).toBe(false);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              rmSync(project.root, { recursive: true, force: true });
            }),
          ),
        );
      }),
    60_000,
  );

  it.effect.each([
    { name: "a build nothing is left of", output: undefined, next: "build again" },
    {
      name: "a build that was exported",
      output: "out/app.apk",
      next: "builds upload --platform android --profile production",
    },
  ])(
    "does not build again after a login that is refused at the upload: $name",
    ({ output, next }) =>
      Effect.gen(function* () {
        const project = setupProject(androidProfile(`echo built >> "$HOME/builds.log"`));
        const logins: string[] = [];
        const refusal = new AuthRequiredError({ message: "Your login is no longer valid." });
        yield* Effect.gen(function* () {
          const error = yield* retryOnceAfterLogin(
            runBuild(project, "android", { refusal, ...(output === undefined ? {} : { output }) }),
            Effect.sync(() => {
              logins.push("login");
            }),
          ).pipe(Effect.provide(makeInteractiveModeLayer(true)), Effect.flip);
          expect(error).toBeInstanceOf(PartialCompletionError);
          expect(error).toMatchObject({
            failure: refusal,
            detail: expect.stringContaining(next),
          });
          expect(logins).toStrictEqual([]);
          expect(readFileSync(path.join(project.root, "builds.log"), "utf8")).toBe("built\n");
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              rmSync(project.root, { recursive: true, force: true });
            }),
          ),
        );
      }),
    60_000,
  );

  it.effect(
    "keeps the git of staged hooks and commands off the repository of the git hook that started it",
    () =>
      Effect.gen(function* () {
        const setHooksPath = "git config core.hooksPath .husky";
        const project = setupProject(androidProfile(setHooksPath));
        const packageJson = path.join(project.dir, "package.json");
        writeFileSync(
          packageJson,
          JSON.stringify({
            name: "fixture",
            scripts: {
              "eas-build-pre-install": setHooksPath,
              "eas-build-on-success": setHooksPath,
            },
          }),
        );
        const userRepository = path.join(project.root, "user-repository");
        execFileSync("git", ["init", "-q", userRepository]);
        const config = path.join(userRepository, ".git", "config");
        const before = readFileSync(config, "utf8");
        yield* Effect.gen(function* () {
          yield* runBuild(project, "android", {
            noUpload: true,
            env: { GIT_DIR: path.join(userRepository, ".git") },
          });
          expect(readFileSync(config, "utf8")).toBe(before);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              rmSync(project.root, { recursive: true, force: true });
            }),
          ),
        );
      }),
    60_000,
  );

  it.effect("infers iOS from the directory of the workspace the profile names", () =>
    Effect.gen(function* () {
      // No channel: the check right after the platform is known stops the build.
      const project = setupProject({ ios: { workspace: "iosApp/App.xcworkspace" } });
      mkdirSync(path.join(project.dir, "iosApp"));
      const error = yield* runBuild(project, undefined).pipe(
        Effect.flip,
        Effect.ensuring(
          Effect.sync(() => {
            rmSync(project.root, { recursive: true, force: true });
          }),
        ),
      );
      expect((error as Error).message).toContain('has no "channel"');
    }),
  );
});
