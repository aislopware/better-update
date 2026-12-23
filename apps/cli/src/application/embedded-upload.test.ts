import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Exit, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { AuthRequiredError, UpdatePublishError } from "../lib/exit-codes";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { OutputModeLive } from "../lib/output-mode";
import { scriptedSpawner, stubSpawner } from "../lib/test-spawner";
import { failureError } from "../lib/test-utils";
import { ApiClientService } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { UpdateAssetUploader } from "../services/update-asset-uploader";
import { runEmbeddedUpload } from "./embedded-upload";

import type { ApiClient } from "../services/api-client";
import type { UploadUpdateAssetInput } from "../services/update-asset-uploader";

const baseAppJson = {
  expo: {
    name: "Embedded Test App",
    slug: "embedded-test-app",
    version: "1.2.3",
    runtimeVersion: "1.2.3",
    ios: { bundleIdentifier: "com.example.embedded", buildNumber: "1" },
    android: { package: "com.example.embedded", versionCode: 1 },
    extra: { betterUpdate: { projectId: "proj_1" } },
  },
};

interface ProjectFixture {
  readonly dir: string;
  readonly bundlePath: string;
  readonly dispose: () => void;
}

const setupProject = (options: {
  readonly appJson?: Record<string, unknown>;
  readonly createBundle?: boolean;
  readonly bundleBytes?: Buffer;
}): ProjectFixture => {
  // realpathSync mirrors upload-workflow.test.ts — @expo/config rejects symlinked
  // project roots on macOS.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "embedded-upload-test-")));
  writeFileSync(
    path.join(dir, "app.json"),
    JSON.stringify(options.appJson ?? baseAppJson, null, 2),
  );
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "embedded-upload-test", version: "1.0.0" }, null, 2),
  );
  const bundlePath = path.join(dir, "embedded.bundle");
  if (options.createBundle !== false) {
    writeFileSync(bundlePath, options.bundleBytes ?? Buffer.from("embedded launch bundle"));
  }
  return { dir, bundlePath, dispose: () => rmSync(dir, { recursive: true, force: true }) };
};

interface ApiRecorder {
  uploadPayload?: Record<string, unknown>;
  createPayload?: Record<string, unknown>;
}

const makeApi = (
  recorder: ApiRecorder,
  opts: { readonly alreadyStored?: boolean } = {},
): ApiClient =>
  ({
    assets: {
      upload: ({ payload }: { payload: Record<string, unknown> }) => {
        recorder.uploadPayload = payload;
        const assets = payload["assets"] as readonly { hash: string }[];
        return Effect.succeed({
          uploaded: opts.alreadyStored
            ? []
            : assets.map((asset) => ({
                hash: asset.hash,
                uploadUrl: "https://example.com/put",
                uploadExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
                uploadHeaders: { "content-type": "application/javascript" },
              })),
          deduplicated: opts.alreadyStored ? assets.map((asset) => asset.hash) : [],
        });
      },
    },
    updates: {
      create: ({ payload }: { payload: Record<string, unknown> }) => {
        recorder.createPayload = payload;
        // The server persists + echoes back the client-pinned id (the embedded
        // baseline registers under it), so reflect that here.
        return Effect.succeed({ id: (payload["id"] as string | undefined) ?? "update_embedded_1" });
      },
    },
    "env-vars": { export: () => Effect.succeed({ items: [] }) },
  }) as unknown as ApiClient;

const makeApiClientLayer = (api: ApiClient) =>
  Layer.succeed(ApiClientService, {
    get: Effect.succeed(api),
    exchangeOneTimeToken: () => Effect.succeed("test-session-token"),
    listOrganizations: Effect.succeed([]),
    setActiveOrganization: () => Effect.void,
  });

const makeAssetUploaderLayer = (recorder: { uploads: UploadUpdateAssetInput[] }) =>
  Layer.succeed(UpdateAssetUploader, {
    uploadAssetBinary: (input: UploadUpdateAssetInput) =>
      Effect.sync(() => {
        recorder.uploads.push(input);
      }),
  });

const stubVaultLayer = Layer.mergeAll(
  makeInteractiveModeLayer(false),
  OutputModeLive,
  DeviceUnlockMemoLive,
  Layer.succeed(IdentityStore, {
    load: Effect.sync(() => null),
    save: () => Effect.void,
    clear: Effect.void,
  }),
);

const makeCliRuntimeLayer = (cwd: string) =>
  Layer.succeed(CliRuntime, {
    argv: [],
    platform: process.platform,
    cwd: Effect.succeed(cwd),
    getEnv: (name: string) => Effect.sync(() => process.env[name]),
    homeDirectory: Effect.succeed(cwd),
    userName: Effect.succeed("test"),
    commandEnvironment: (overrides = {}) => Effect.succeed(overrides),
    setExitCode: () => Effect.void,
  });

// `readExpoPublicConfig` shells `bunx expo config --json` and JSON-parses the
// stdout, so the default spawner prints "{}". Git commands tolerate any stdout.
const run = (
  project: ProjectFixture,
  api: ApiClient,
  uploadRecorder: { uploads: UploadUpdateAssetInput[] },
  options: Parameters<typeof runEmbeddedUpload>[0],
  spawner = stubSpawner("{}"),
) => {
  const originalCwd = process.cwd();
  process.chdir(project.dir);
  return runEmbeddedUpload(options).pipe(
    Effect.provide(
      Layer.mergeAll(
        makeApiClientLayer(api),
        makeAssetUploaderLayer(uploadRecorder),
        makeCliRuntimeLayer(project.dir),
        NodeServices.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        stubVaultLayer,
      ),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        process.chdir(originalCwd);
        project.dispose();
      }),
    ),
  );
};

// A valid lowercase app.manifest UUID — the value the device reports as
// expo-embedded-update-id; the baseline must be registered under THIS id.
const EMBEDDED_ID = "cccccccc-0000-0000-0000-aaaa00000000";

const baseOptions = (overrides: Partial<Parameters<typeof runEmbeddedUpload>[0]> = {}) => ({
  platform: "ios" as const,
  bundlePath: "embedded.bundle",
  embeddedId: EMBEDDED_ID,
  branch: "main",
  channel: undefined,
  runtimeVersion: undefined,
  message: undefined,
  environment: undefined,
  profileName: undefined,
  auto: true,
  ...overrides,
});

describe(runEmbeddedUpload, () => {
  it.effect("uploads the launch bundle and registers an isEmbedded update", () =>
    Effect.gen(function* () {
      const project = setupProject({});
      const recorder: ApiRecorder = {};
      const uploadRecorder = { uploads: [] as UploadUpdateAssetInput[] };

      const result = yield* run(project, makeApi(recorder), uploadRecorder, baseOptions());

      // The create payload carries the embedded baseline flag + a single launch asset.
      expect(recorder.createPayload?.["isEmbedded"]).toBe(true);
      // The baseline is registered under the supplied app.manifest UUID, NOT a
      // server-minted id.
      expect(recorder.createPayload?.["id"]).toBe(EMBEDDED_ID);
      expect(recorder.createPayload?.["branch"]).toBe("main");
      expect(recorder.createPayload?.["platform"]).toBe("ios");
      expect(recorder.createPayload?.["runtimeVersion"]).toBe("1.2.3");
      const createAssets = recorder.createPayload?.["assets"] as readonly {
        hash: string;
        isLaunch: boolean;
        key: string;
      }[];
      expect(createAssets).toHaveLength(1);
      expect(createAssets[0]?.isLaunch).toBe(true);
      expect(createAssets[0]?.key).toBe("embedded.bundle");

      // The launch asset is namespaced as JavaScript and registered for upload.
      const uploadAssets = recorder.uploadPayload?.["assets"] as readonly {
        hash: string;
        contentType: string;
      }[];
      expect(uploadAssets[0]?.contentType).toBe("application/javascript");
      // The launch-asset hash in create matches the registered/uploaded hash.
      expect(createAssets[0]?.hash).toBe(uploadAssets[0]?.hash);
      expect(result.launchAssetHash).toBe(uploadAssets[0]?.hash);

      // Bytes were PUT to storage (not yet present server-side).
      expect(uploadRecorder.uploads).toHaveLength(1);
      expect(uploadRecorder.uploads[0]?.hash).toBe(result.launchAssetHash);
      expect(result.reused).toBe(false);
      // The registered baseline id is exactly the supplied embedded id.
      expect(result.updateId).toBe(EMBEDDED_ID);
    }),
  );

  it.effect("skips the binary PUT when the server already has the bytes", () =>
    Effect.gen(function* () {
      const project = setupProject({});
      const recorder: ApiRecorder = {};
      const uploadRecorder = { uploads: [] as UploadUpdateAssetInput[] };

      const result = yield* run(
        project,
        makeApi(recorder, { alreadyStored: true }),
        uploadRecorder,
        baseOptions(),
      );

      expect(uploadRecorder.uploads).toHaveLength(0);
      expect(result.reused).toBe(true);
      // The update is still registered against the existing launch asset.
      expect(recorder.createPayload?.["isEmbedded"]).toBe(true);
    }),
  );

  it.effect("honours an explicit --runtime-version over the app config", () =>
    Effect.gen(function* () {
      const project = setupProject({});
      const recorder: ApiRecorder = {};
      const uploadRecorder = { uploads: [] as UploadUpdateAssetInput[] };

      yield* run(
        project,
        makeApi(recorder),
        uploadRecorder,
        baseOptions({ runtimeVersion: "9.9.9" }),
      );

      expect(recorder.createPayload?.["runtimeVersion"]).toBe("9.9.9");
    }),
  );

  it.effect("--profile applies its env block to the fingerprint runtime version", () =>
    Effect.gen(function* () {
      const project = setupProject({
        appJson: { expo: { ...baseAppJson.expo, runtimeVersion: { policy: "fingerprint" } } },
      });
      writeFileSync(
        path.join(project.dir, "eas.json"),
        JSON.stringify({
          build: { staging: { environment: "preview", env: { APP_VARIANT: "staging" } } },
        }),
      );
      const recorder: ApiRecorder = {};
      yield* run(
        project,
        makeApi(recorder),
        { uploads: [] },
        baseOptions({ profileName: "staging" }),
        scriptedSpawner(({ env }) => ({
          stdout: JSON.stringify({ hash: `hash-${env["APP_VARIANT"] ?? "unset"}` }),
        })),
      );
      expect(recorder.createPayload?.["runtimeVersion"]).toBe("hash-staging");
      expect(recorder.createPayload?.["extra"]).toMatchObject({ environment: "preview" });
    }),
  );

  it.effect("a refused login keeps its own error", () =>
    Effect.gen(function* () {
      const refused = new AuthRequiredError({ message: "Your login is no longer valid." });
      const api = makeApi({});
      const error = yield* run(
        setupProject({}),
        {
          ...api,
          updates: { ...api.updates, create: () => Effect.fail(refused) },
        } as unknown as ApiClient,
        { uploads: [] },
        baseOptions(),
      ).pipe(Effect.flip);
      expect(error).toBe(refused);
    }),
  );

  it.effect("fails with UpdatePublishError when the bundle file is missing", () =>
    Effect.gen(function* () {
      const project = setupProject({ createBundle: false });
      const recorder: ApiRecorder = {};
      const uploadRecorder = { uploads: [] as UploadUpdateAssetInput[] };

      const exit = yield* run(project, makeApi(recorder), uploadRecorder, baseOptions()).pipe(
        Effect.exit,
      );

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const err = failureError(exit);
        expect(err).toBeInstanceOf(UpdatePublishError);
        expect((err as UpdatePublishError).message).toContain("Embedded bundle not found");
      }
      // No registration happens when the bundle is absent.
      expect(recorder.uploadPayload).toBeUndefined();
    }),
  );

  it.effect("names an empty bundle before it registers an asset", () =>
    Effect.gen(function* () {
      const project = setupProject({ bundleBytes: Buffer.alloc(0) });
      const recorder: ApiRecorder = {};
      const error = yield* run(project, makeApi(recorder), { uploads: [] }, baseOptions()).pipe(
        Effect.flip,
      );
      expect(error).toBeInstanceOf(UpdatePublishError);
      expect(error.message).toContain(`${project.bundlePath} is empty`);
      expect(recorder.uploadPayload).toBeUndefined();
    }),
  );

  it.effect("fails with UpdatePublishError before any upload when --embedded-id is malformed", () =>
    Effect.gen(function* () {
      const project = setupProject({});
      const recorder: ApiRecorder = {};
      const uploadRecorder = { uploads: [] as UploadUpdateAssetInput[] };

      const exit = yield* run(
        project,
        makeApi(recorder),
        uploadRecorder,
        baseOptions({ embeddedId: "NOT-A-UUID" }),
      ).pipe(Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const err = failureError(exit);
        expect(err).toBeInstanceOf(UpdatePublishError);
        expect((err as UpdatePublishError).message).toContain("Invalid --embedded-id");
      }
      // Fail-fast: no asset registration + no bytes PUT for a malformed id.
      expect(recorder.uploadPayload).toBeUndefined();
      expect(uploadRecorder.uploads).toHaveLength(0);
    }),
  );
});
