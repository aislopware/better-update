import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TestConsole } from "effect/testing";

import { BaseDownloadError } from "../lib/exit-codes";
import { makeOutputModeLayer } from "../lib/output-mode";
import { makeKeypairAndCert } from "../lib/test-code-signing";
import { scriptedSpawner } from "../lib/test-spawner";
import { ApiClientService } from "../services/api-client";
import { BsdiffService } from "../services/bsdiff";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { PatchUploader } from "../services/patch-uploader";
import { PresignedDownloadClient } from "../services/presigned-download";
import { PresignedUploadClient } from "../services/presigned-upload";
import { UpdateAssetUploader } from "../services/update-asset-uploader";
import { gitCreateFields, publishPlatform } from "./update-publish-platform";

import type { GitContext } from "../lib/git-context";
import type { PublishPlatformParams } from "./update-publish-platform";

// gitCreateFields is the pure seam that maps the (best-effort) git context onto
// the `api.updates.create` body. EAS persists gitCommitHash + isGitWorkingTreeDirty
// on every update; better-update mirrors that — commit + dirty are sent ALWAYS
// (not gated on --auto). The previously-dropped values (gitCtx.commit/.dirty)
// must now reach the payload; a non-git project must still publish (commit
// omitted, dirty false).

const git = (overrides: Partial<GitContext>): GitContext => ({
  ref: undefined,
  commit: undefined,
  commitMessage: undefined,
  dirty: false,
  ...overrides,
});

describe(gitCreateFields, () => {
  it("emits commit + dirty when git resolved a HEAD SHA on a clean tree", () => {
    expect(gitCreateFields(git({ commit: "a1b2c3", dirty: false }))).toStrictEqual({
      gitCommit: "a1b2c3",
      gitDirty: false,
    });
  });

  it("carries a dirty working tree through to the payload", () => {
    expect(gitCreateFields(git({ commit: "deadbeef", dirty: true }))).toStrictEqual({
      gitCommit: "deadbeef",
      gitDirty: true,
    });
  });

  it("omits gitCommit (via compact) but still sends gitDirty:false on a non-git project", () => {
    // The best-effort gap: no readable git → commit undefined. compact drops the
    // key so the optional schema field is absent, and dirty defaults to false.
    const fields = gitCreateFields(git({ commit: undefined, dirty: false }));
    expect(fields).toStrictEqual({ gitDirty: false });
    expect("gitCommit" in fields).toBe(false);
  });
});

const SERVER = "https://api.example.com";

interface CreatePayload {
  readonly id?: string;
  readonly manifestBody?: string;
  readonly runtimeVersion?: string;
  readonly fingerprintHash?: string;
  readonly assets: readonly {
    readonly key: string;
    readonly hash: string;
    readonly isLaunch: boolean;
    readonly contentChecksum: string;
  }[];
}

const patchBase = (updateId: string, launchAssetHash: string) => ({
  updateId,
  launchAssetHash,
  runtimeVersion: "1.0.0",
  platform: "ios",
  isEmbedded: false,
  createdAt: "2026-06-01T00:00:00.000Z",
});

/**
 * Publishes an iOS export that lists one image twice; returns the create body and
 * the patch bases it fetched. The branch has one base with the bundle just
 * published and one with another bundle.
 */
const publishExport = (
  signing: Pick<PublishPlatformParams, "signedPayload" | "codeSigning">,
  overrides: Partial<PublishPlatformParams> = {},
  /** Runs after the server has applied the create, before it answers. */
  beforeAnswer: Effect.Effect<unknown> = Effect.void,
) => {
  const dir = mkdtempSync(path.join(tmpdir(), "publish-platform-test-"));
  writeFileSync(path.join(dir, "bundle.js"), "console.log('bundle')");
  writeFileSync(path.join(dir, "0123abcd"), "same image in two folders");
  writeFileSync(
    path.join(dir, "metadata.json"),
    JSON.stringify({
      fileMetadata: {
        ios: {
          bundle: "bundle.js",
          assets: [
            { path: "0123abcd", ext: "png" },
            { path: "0123abcd", ext: "png" },
          ],
        },
      },
    }),
  );
  const created: CreatePayload[] = [];
  const fetchedBases: string[] = [];
  const api = {
    assets: { upload: () => Effect.succeed({ uploaded: [], deduplicated: [] }) },
    updates: {
      create: ({ payload }: { readonly payload: CreatePayload }) =>
        Effect.sync(() => {
          created.push(payload);
          return { id: payload.id ?? "server-id" };
        }).pipe(Effect.tap(beforeAnswer)),
      listPatchBases: () =>
        Effect.sync(() => [
          patchBase(
            "same-bundle",
            created[0]?.assets.find((asset) => asset.isLaunch)?.hash ?? "missing",
          ),
          patchBase("other-bundle", "other-hash"),
        ]),
    },
  };
  const unused = {} as never;
  const services = Layer.mergeAll(
    NodeServices.layer,
    makeOutputModeLayer(false),
    Layer.succeed(ApiClientService, {
      get: Effect.succeed(api),
    } as unknown as typeof ApiClientService.Service),
    Layer.succeed(ConfigStore, {
      getBaseUrl: Effect.succeed(SERVER),
      getWebUrl: Effect.succeed("https://example.com"),
      getAssetCdnUrl: Effect.succeed("https://cdn.example.com"),
    }),
    Layer.succeed(CliRuntime, {
      commandEnvironment: (env = {}) => Effect.succeed(env),
    } as unknown as typeof CliRuntime.Service),
    // Answers `@expo/fingerprint` with a hash that names the variable it was given.
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      scriptedSpawner(({ env }) => ({
        stdout: JSON.stringify({ hash: `hash-${env["APP_VARIANT"] ?? "unset"}` }),
      })),
    ),
    Layer.succeed(UpdateAssetUploader, unused),
    Layer.succeed(BsdiffService, unused),
    Layer.succeed(PatchUploader, unused),
    // Stops after recording the base: a base that fails to download is skipped.
    Layer.succeed(PresignedDownloadClient, {
      downloadToFile: ({ url }) =>
        Effect.sync(() => {
          fetchedBases.push(url);
        }).pipe(Effect.andThen(Effect.fail(new BaseDownloadError({ message: "offline" })))),
    }),
    Layer.succeed(PresignedUploadClient, unused),
  );
  return publishPlatform({
    projectRoot: dir,
    exportDir: dir,
    projectId: "proj_example",
    slug: "example",
    branch: "main",
    groupId: "group",
    message: "message",
    environment: "production",
    environmentVars: {},
    expoClientConfig: {},
    clear: false,
    expoConfig: { name: "Example", slug: "example", runtimeVersion: "1.0.0" },
    platform: "ios",
    rolloutPercentage: undefined,
    skipBundler: true,
    noBytecode: false,
    sourceMaps: false,
    patchBaseWindow: 0,
    noPatches: true,
    patchWorkDir: dir,
    gitContext: git({}),
    onCreated: () => Effect.void,
    ...signing,
    ...overrides,
  }).pipe(
    Effect.provide(services),
    Effect.map((result) => ({ result, created, fetchedBases })),
    Effect.ensuring(
      Effect.sync(() => {
        rmSync(dir, { recursive: true, force: true });
      }),
    ),
  );
};

describe(publishPlatform, () => {
  effectIt.effect("says that the update may be live when interrupted while creating it", () =>
    Effect.gen(function* () {
      const requested = yield* Deferred.make<true>();
      const publish = yield* Effect.forkChild(
        publishExport(
          { signedPayload: null, codeSigning: null },
          {},
          Deferred.succeed(requested, true).pipe(Effect.andThen(Effect.never)),
        ),
      );
      yield* Deferred.await(requested);
      yield* Fiber.interrupt(publish);
      expect((yield* TestConsole.errorLines).join("\n")).toContain(
        "the ios update of group group may already be live",
      );
    }),
  );

  effectIt.effect("hashes the fingerprint runtime version with the pulled variables", () =>
    Effect.gen(function* () {
      const { created } = yield* publishExport(
        { signedPayload: null, codeSigning: null },
        {
          environmentVars: { APP_VARIANT: "staging" },
          expoConfig: { slug: "example", runtimeVersion: { policy: "fingerprint" } },
        },
      );
      expect(created).toMatchObject([
        { runtimeVersion: "hash-staging", fingerprintHash: "hash-staging" },
      ]);
    }),
  );

  effectIt.effect("makes no patch from a base that already has the published bundle", () =>
    Effect.gen(function* () {
      const { result, fetchedBases } = yield* publishExport(
        { signedPayload: null, codeSigning: null },
        { noPatches: false, patchBaseWindow: 5 },
      );
      expect(result.patches?.attempted).toBe(1);
      expect(fetchedBases).toStrictEqual([
        expect.stringContaining("/bundle/other-bundle/other-hash"),
      ]);
    }),
  );

  // The server refuses a signed manifest whose assets differ from the request's.
  effectIt.effect("lists a repeated asset once in the signed manifest and in the request", () =>
    Effect.gen(function* () {
      const { privateKeyPem, certificatePem } = makeKeypairAndCert();
      const { created } = yield* publishExport({
        signedPayload: null,
        codeSigning: {
          privateKeyPem,
          certificateChainPem: certificatePem,
          keyid: "main",
          serverBaseUrl: SERVER,
        },
      });
      const [payload] = created;
      const manifest = JSON.parse(payload?.manifestBody ?? "{}") as {
        readonly id: string;
        readonly launchAsset: { readonly key: string };
        readonly assets: readonly { readonly key: string }[];
      };
      expect(payload?.assets.map((asset) => asset.key)).toStrictEqual(["bundle.js", "0123abcd"]);
      expect([manifest.launchAsset, ...manifest.assets].map((asset) => asset.key)).toStrictEqual([
        "bundle.js",
        "0123abcd",
      ]);
      expect(payload?.id).toBe(manifest.id);
    }),
  );

  effectIt.effect("sends the id of a pre-signed manifest file as the update's id", () =>
    Effect.gen(function* () {
      const id = "01890c4a-0000-7000-8000-0000000000aa";
      const { created, result } = yield* publishExport({
        codeSigning: null,
        signedPayload: {
          manifestBody: JSON.stringify({
            id,
            launchAsset: { url: `${SERVER}/manifest/proj_example/bundle/${id}/hash` },
          }),
          signature: "sig",
          certificateChain: "cert",
        },
      });
      expect(created).toMatchObject([{ id }]);
      expect(result.updateId).toBe(id);
    }),
  );
});
