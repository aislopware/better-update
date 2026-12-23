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
import { ChildProcessSpawner } from "effect/process";

import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { makeOutputModeLayer } from "../lib/output-mode";
import { scriptedSpawner } from "../lib/test-spawner";
import { ApiClientService } from "../services/api-client";
import { BsdiffService } from "../services/bsdiff";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { PatchUploader } from "../services/patch-uploader";
import { PresignedDownloadClient } from "../services/presigned-download";
import { PresignedUploadClient } from "../services/presigned-upload";
import { UpdateAssetUploader } from "../services/update-asset-uploader";
import { runUpdatePublish } from "./update-publish";

/** Plays `expo export` (writes a bundle), `expo config`, `@expo/fingerprint` and git. */
const spawner = scriptedSpawner(({ command, args }) => {
  if (command !== "bunx") {
    return {};
  }
  if (args.includes("@expo/fingerprint")) {
    return { stdout: '{"hash":"local-hash"}' };
  }
  const outputDir = args[args.indexOf("--output-dir") + 1];
  if (args.includes("--output-dir") && outputDir !== undefined) {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(path.join(outputDir, "index.hbc"), "bundle");
    writeFileSync(
      path.join(outputDir, "metadata.json"),
      JSON.stringify({ fileMetadata: { ios: { bundle: "index.hbc", assets: [] } } }),
    );
  }
  return { stdout: "{}" };
});

const makeProject = Effect.acquireRelease(
  Effect.sync(() => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "update-publish-")));
    writeFileSync(path.join(dir, "package.json"), '{"name":"fixture"}');
    writeFileSync(path.join(dir, "eas.json"), '{"projectId":"proj_example"}');
    writeFileSync(
      path.join(dir, "app.json"),
      JSON.stringify({
        expo: { name: "Fixture", slug: "fixture", runtimeVersion: { policy: "fingerprint" } },
      }),
    );
    return dir;
  }),
  (dir) =>
    Effect.sync(() => {
      rmSync(dir, { recursive: true, force: true });
    }),
);

const publish = (dir: string) => {
  const unused = {} as never;
  const api = {
    projects: { get: () => Effect.succeed({ name: "Fixture", slug: "fixture" }) },
    "env-vars": { export: () => Effect.succeed({ items: [] }) },
    assets: { upload: () => Effect.succeed({ uploaded: [], deduplicated: [] }) },
    updates: { create: () => Effect.succeed({ id: "update_1" }) },
    // Every recorded build has another runtime version.
    builds: {
      list: ({ query }: { readonly query: { readonly runtimeVersion?: string } }) =>
        Effect.succeed({ items: query.runtimeVersion === undefined ? [{}] : [] }),
    },
  };
  return runUpdatePublish({
    branch: "main",
    channel: undefined,
    platform: "ios",
    message: "message",
    auto: true,
    environment: undefined,
    profileName: undefined,
    clear: false,
    allowDirty: true,
    rolloutPercentage: undefined,
    inputDir: undefined,
    skipBundler: false,
    emitMetadata: true,
    noBytecode: false,
    sourceMaps: false,
    manifestBodyFile: undefined,
    signatureFile: undefined,
    certificateChainFile: undefined,
    manifestBodyFileIos: undefined,
    signatureFileIos: undefined,
    certificateChainFileIos: undefined,
    manifestBodyFileAndroid: undefined,
    signatureFileAndroid: undefined,
    certificateChainFileAndroid: undefined,
    privateKeyPath: undefined,
    patchBaseWindow: 0,
    noPatches: true,
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        makeInteractiveModeLayer(false),
        makeOutputModeLayer(true),
        DeviceUnlockMemoLive,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(ApiClientService, {
          get: Effect.succeed(api),
        } as unknown as typeof ApiClientService.Service),
        Layer.succeed(CliRuntime, {
          argv: [],
          platform: process.platform,
          cwd: Effect.succeed(dir),
          getEnv: () => Effect.sync((): string | undefined => undefined),
          homeDirectory: Effect.succeed(dir),
          userName: Effect.succeed("test"),
          commandEnvironment: (overrides = {}) => Effect.succeed(overrides),
          setExitCode: () => Effect.void,
        }),
        Layer.succeed(ConfigStore, {
          getBaseUrl: Effect.succeed("https://api.example.com"),
          getWebUrl: Effect.succeed("https://example.com"),
          getAssetCdnUrl: Effect.succeed("https://cdn.example.com"),
        }),
        Layer.succeed(IdentityStore, {
          load: Effect.sync(() => null),
          save: () => Effect.void,
          clear: Effect.void,
        }),
        Layer.succeed(UpdateAssetUploader, unused),
        Layer.succeed(BsdiffService, unused),
        Layer.succeed(PatchUploader, unused),
        Layer.succeed(PresignedDownloadClient, unused),
        Layer.succeed(PresignedUploadClient, unused),
      ),
    ),
  );
};

describe(runUpdatePublish, () => {
  it.effect("--emit-metadata without --input-dir leaves the file in dist/", () =>
    Effect.gen(function* () {
      const dir = yield* makeProject;
      const result = yield* publish(dir);
      const file = path.join(dir, "dist", "eas-update-metadata.json");
      expect(result.metadataFile).toBe(file);
      expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
        groupId: result.groupId,
        updates: [{ platform: "ios", updateId: "update_1", runtimeVersion: "local-hash" }],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a metadata file that cannot be written does not fail a live publish", () =>
    Effect.gen(function* () {
      const dir = yield* makeProject;
      writeFileSync(path.join(dir, "dist"), "a file where the directory should be");
      const result = yield* publish(dir);
      expect(result.metadataFile).toBeNull();
      expect(result.results.map((entry) => entry.updateId)).toStrictEqual(["update_1"]);
      expect(existsSync(path.join(dir, "eas-update-metadata.json"))).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a fingerprint runtime version that no recorded build has", () =>
    Effect.gen(function* () {
      const { warnings } = yield* publish(yield* makeProject);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("local-hash");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
