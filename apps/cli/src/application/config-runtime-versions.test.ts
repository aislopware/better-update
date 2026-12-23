import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { scriptedSpawner } from "../lib/test-spawner";
import { makeTestVault, testCommandServices } from "../lib/test-vault";
import { CliRuntime } from "../services/cli-runtime";
import { readConfigRuntimeVersions, resolveConfigRuntimeVersion } from "./config-runtime-versions";
import { runUpdateRollback } from "./update-rollback";

import type { ApiClient } from "../services/api-client";

const EXPO_CONFIG = {
  name: "Example",
  slug: "example",
  version: "1.0.0",
  runtimeVersion: { policy: "fingerprint" },
  ios: { bundleIdentifier: "com.example.app" },
  android: { package: "com.example.app" },
};

/** Answers `@expo/fingerprint` with the platform and the variable it was started with. */
const fingerprintSpawner = scriptedSpawner(({ command, args, env }) => {
  if (command !== "bunx") {
    // `git` finds no repository.
    return { exitCode: 128 };
  }
  const platform = args[args.indexOf("--platform") + 1];
  return { stdout: JSON.stringify({ hash: `${platform}-${env["APP_VARIANT"] ?? "unset"}` }) };
});

/** A project with a `fingerprint` runtime version, and APP_VARIANT stored for its environment. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  // @expo/config refuses a symlinked project root, which macOS temp paths are.
  const projectRoot = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const files = {
    "app.json": { expo: EXPO_CONFIG },
    "eas.json": { projectId: "proj_example" },
    "package.json": { name: "example", version: "1.0.0" },
  };
  for (const [name, content] of Object.entries(files)) {
    yield* fs.writeFileString(path.join(projectRoot, name), JSON.stringify(content));
  }

  const vault = yield* makeTestVault;
  const sealed = yield* vault.seal("envVarValue", { value: "staging" });
  const created: Record<string, unknown>[] = [];
  const api = {
    ...vault.api,
    orgVault: {
      ...vault.api.orgVault,
      get: () => Effect.succeed({ vaultVersion: 1, envVaultCutoverAt: null }),
    },
    "env-vars": {
      export: ({ query }: { readonly query: { readonly environment: string } }) =>
        Effect.succeed({
          items: [
            {
              ...sealed,
              key: "APP_VARIANT",
              environment: query.environment,
              visibility: "plaintext",
            },
          ],
        }),
    },
    branches: { list: () => Effect.succeed({ items: [], total: 0, page: 1, limit: 100 }) },
    updates: {
      create: ({ payload }: { readonly payload: Record<string, unknown> }) =>
        Effect.sync(() => {
          created.push(payload);
          return { id: "upd_example", createdAt: "2026-06-01T00:00:00.000Z" };
        }),
    },
  } as unknown as ApiClient;

  const base = testCommandServices({ projectRoot, api, privateKey: vault.privateKey });
  const runtime = yield* CliRuntime.pipe(Effect.provide(base));
  const services = Layer.mergeAll(
    base,
    Layer.succeed(CliRuntime, {
      ...runtime,
      commandEnvironment: (overrides = {}) => Effect.succeed({ ...overrides }),
    }),
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fingerprintSpawner),
  );
  return { projectRoot, services, created };
});

const withFileSystem = Effect.provide(NodeServices.layer);

describe(resolveConfigRuntimeVersion, () => {
  it.effect("hashes a fingerprint runtime version with the given variables", () =>
    Effect.gen(function* () {
      const { projectRoot, services } = yield* setup;
      const runtimeVersion = yield* resolveConfigRuntimeVersion({
        config: EXPO_CONFIG,
        platform: "ios",
        projectRoot,
        envVars: { APP_VARIANT: "local" },
      }).pipe(Effect.provide(services));
      expect(runtimeVersion).toBe("ios-local");
    }).pipe(withFileSystem),
  );
});

describe(readConfigRuntimeVersions, () => {
  it.effect("hashes with the variables of the environment", () =>
    Effect.gen(function* () {
      const { services } = yield* setup;
      const resolution = yield* readConfigRuntimeVersions({
        platform: "all",
        environment: "preview",
      }).pipe(Effect.provide(services));
      expect(resolution).toStrictEqual({
        _tag: "Resolved",
        runtimeVersions: { ios: "ios-staging", android: "android-staging" },
      });
    }).pipe(withFileSystem),
  );
});

describe(runUpdateRollback, () => {
  const rollback = (runtimeVersion: string | undefined) =>
    runUpdateRollback({
      branch: "main",
      branchId: undefined,
      platform: "all",
      environment: "preview",
      message: undefined,
      commitTime: undefined,
      directiveBodyFile: undefined,
      signatureFile: undefined,
      certificateChainFile: undefined,
      privateKeyPath: undefined,
      runtimeVersion,
      targets: undefined,
      onCreated: undefined,
    });

  it.effect("rolls back the runtime versions the environment's variables give", () =>
    Effect.gen(function* () {
      const { services, created } = yield* setup;
      yield* rollback(undefined).pipe(Effect.provide(services));
      expect(created).toMatchObject([
        { platform: "ios", runtimeVersion: "ios-staging" },
        { platform: "android", runtimeVersion: "android-staging" },
      ]);
    }).pipe(withFileSystem),
  );

  it.effect("checks --runtime-version against those runtime versions", () =>
    Effect.gen(function* () {
      const { services, created } = yield* setup;
      const error = yield* rollback("ios-staging").pipe(Effect.provide(services), Effect.flip);
      expect(error.message).toContain("ios ios-staging, android android-staging");
      expect(created).toStrictEqual([]);
    }).pipe(withFileSystem),
  );
});
