import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { UpdateRollbackError } from "../lib/exit-codes";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { OutputModeLive } from "../lib/output-mode";
import { failureError } from "../lib/test-utils";
import { ApiClientService } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { runUpdateRollback } from "./update-rollback";

import type { ApiClient } from "../services/api-client";
import type { RollbackCreated } from "./update-rollback";

// nativeVersion: iOS resolves 2.0.0(12), Android 2.0.0(34).
const nativeVersionAppJson = {
  expo: {
    name: "Rollback Test App",
    slug: "rollback-test-app",
    version: "2.0.0",
    runtimeVersion: { policy: "nativeVersion" },
    ios: { bundleIdentifier: "com.example.rollback", buildNumber: "12" },
    android: { package: "com.example.rollback", versionCode: 34 },
    extra: { betterUpdate: { projectId: "proj_example" } },
  },
};

const setupProject = () => {
  // realpathSync: @expo/config rejects symlinked project roots on macOS.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "update-rollback-test-")));
  writeFileSync(path.join(dir, "app.json"), JSON.stringify(nativeVersionAppJson, null, 2));
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "update-rollback-test", version: "1.0.0" }, null, 2),
  );
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
};

const makeApi = (created: Record<string, unknown>[]): ApiClient =>
  ({
    updates: {
      create: ({ payload }: { readonly payload: Record<string, unknown> }) =>
        Effect.sync(() => {
          created.push(payload);
          return { id: `upd_${String(payload["platform"])}` };
        }),
    },
    "env-vars": { export: () => Effect.succeed({ items: [] }) },
  }) as unknown as ApiClient;

// `bunx expo config --json` stub; runtime versions come from the static app.json.
const stubSpawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, {
  string: () => Effect.succeed("{}"),
} as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"]);

const layers = (dir: string, api: ApiClient) =>
  Layer.mergeAll(
    Layer.succeed(ApiClientService, {
      get: Effect.succeed(api),
      exchangeOneTimeToken: () => Effect.succeed("test-session-token"),
      listOrganizations: Effect.succeed([]),
      setActiveOrganization: () => Effect.void,
    }),
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: process.platform,
      cwd: Effect.succeed(dir),
      getEnv: (name: string) => Effect.sync(() => process.env[name]),
      homeDirectory: Effect.succeed(dir),
      userName: Effect.succeed("test"),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: () => Effect.void,
    }),
    NodeServices.layer,
    stubSpawnerLayer,
    makeInteractiveModeLayer(false),
    OutputModeLive,
    DeviceUnlockMemoLive,
    Layer.succeed(IdentityStore, {
      load: Effect.sync(() => null),
      save: () => Effect.void,
      clear: Effect.void,
    }),
  );

const rollback = (
  options: Partial<Parameters<typeof runUpdateRollback>[0]>,
  onCreated?: (created: RollbackCreated) => Effect.Effect<void>,
) => {
  const project = setupProject();
  const created: Record<string, unknown>[] = [];
  const originalCwd = process.cwd();
  process.chdir(project.dir);
  const effect = runUpdateRollback({
    branch: "production",
    platform: "all",
    environment: "production",
    message: undefined,
    commitTime: undefined,
    directiveBodyFile: undefined,
    signatureFile: undefined,
    certificateChainFile: undefined,
    privateKeyPath: undefined,
    runtimeVersion: undefined,
    targets: undefined,
    onCreated,
    ...options,
  }).pipe(
    Effect.provide(layers(project.dir, makeApi(created))),
    Effect.ensuring(
      Effect.sync(() => {
        process.chdir(originalCwd);
        project.dispose();
      }),
    ),
  );
  return { effect, created };
};

describe(runUpdateRollback, () => {
  it.effect("resolves each platform's own runtime by default", () => {
    const { effect, created } = rollback({});
    return Effect.gen(function* () {
      yield* effect;
      expect(
        created.map((payload) => [payload["platform"], payload["runtimeVersion"]]),
      ).toStrictEqual([
        ["ios", "2.0.0(12)"],
        ["android", "2.0.0(34)"],
      ]);
    });
  });

  it.effect("refuses one --runtime-version for platforms on different runtimes", () => {
    const { effect, created } = rollback({ runtimeVersion: "2.0.0(12)" });
    return Effect.gen(function* () {
      const error = failureError(yield* Effect.exit(effect));
      expect(error).toBeInstanceOf(UpdateRollbackError);
      expect(error?.message).toContain("ios 2.0.0(12), android 2.0.0(34)");
      expect(error?.message).toContain("--platform");
      expect(created).toStrictEqual([]);
    });
  });

  it.effect("applies --runtime-version to a single --platform", () => {
    const { effect, created } = rollback({ platform: "ios", runtimeVersion: "1.9.0(11)" });
    return Effect.gen(function* () {
      yield* effect;
      expect(created).toMatchObject([{ platform: "ios", runtimeVersion: "1.9.0(11)" }]);
    });
  });

  it.effect("targets roll back exactly those platforms and runtimes, reporting each", () => {
    const reported: RollbackCreated[] = [];
    const { effect, created } = rollback({ targets: { android: "1.0.0(7)" } }, (entry) =>
      Effect.sync(() => {
        reported.push(entry);
      }),
    );
    return Effect.gen(function* () {
      const result = yield* effect;
      expect(created).toMatchObject([{ platform: "android", runtimeVersion: "1.0.0(7)" }]);
      expect(reported).toStrictEqual([
        { platform: "android", updateId: "upd_android", groupId: result.groupId },
      ]);
    });
  });
});
