import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { buildSignedPayloadFromRender } from "../lib/signed-payloads";
import { makeKeypairAndCert } from "../lib/test-code-signing";
import { ApiClientService } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { runUpdatePromote } from "./update-promote";

const SOURCE_ID = "01890c4a-0000-7000-8000-0000000000aa";
const SERVER = "https://api.example.com";

const { privateKeyPem, certificatePem } = makeKeypairAndCert();

const signedSource = buildSignedPayloadFromRender({
  update: {
    id: SOURCE_ID,
    createdAt: "2026-01-01T00:00:00.000Z",
    runtimeVersion: "1.0.0",
    metadata: {},
    extra: {},
  },
  assets: [
    {
      key: "bundle",
      hash: "launch-hash",
      contentChecksum: "launch-checksum",
      contentType: "application/javascript",
      fileExt: "js",
      isLaunch: true,
    },
  ],
  assetBaseUrl: "https://cdn.example.com",
  serverBaseUrl: SERVER,
  projectId: "proj_example",
  codeSigning: { privateKeyPem, certificateChainPem: certificatePem, keyid: "main" },
});

interface SignedUpdate {
  readonly sourceUpdateId: string;
  readonly manifestBody: string;
  readonly signature: string;
  readonly certificateChain: string;
}

interface Sent {
  readonly sourceUpdateId: string;
  readonly destinationChannel: string;
  readonly signedUpdates?: readonly SignedUpdate[];
}

/** A project folder with a key pair, a certificate and signed files of `SOURCE_ID`. */
const withProject = <Value, Err, Req>(
  use: (dir: string) => Effect.Effect<Value, Err, Req>,
): Effect.Effect<Value, Err, Req> =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "update-promote-test-")));
      const source = yield* signedSource.pipe(Effect.orDie);
      const files: Readonly<Record<string, string>> = {
        "app.json": JSON.stringify({
          expo: {
            name: "Promote Test App",
            slug: "promote-test-app",
            updates: { codeSigningCertificate: "./cert.pem" },
          },
        }),
        "package.json": JSON.stringify({ name: "promote-test", version: "1.0.0" }),
        "cert.pem": certificatePem,
        "key.pem": privateKeyPem,
        "manifest.json": source.manifestBody,
        "other-manifest.json": source.manifestBody.replaceAll(
          SOURCE_ID,
          `${SOURCE_ID.slice(0, -2)}bb`,
        ),
        "manifest.sig": source.signature,
      };
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(path.join(dir, name), content);
      }
      return dir;
    }),
    use,
    (dir) =>
      Effect.sync(() => {
        rmSync(dir, { recursive: true, force: true });
      }),
  );

const promote = (params: {
  readonly files?: Readonly<
    Partial<
      Record<
        "manifestBodyFile" | "signatureFile" | "certificateChainFile" | "privateKeyPath",
        string
      >
    >
  >;
  readonly serverConfig?: Record<string, unknown>;
  readonly sourceIsSigned?: boolean;
}) =>
  withProject((dir) => {
    const sent: Sent[] = [];
    const file = (name: string | undefined) =>
      name === undefined ? undefined : path.join(dir, name);
    const api = {
      updates: {
        get: () =>
          signedSource.pipe(
            Effect.map((source) => ({
              manifestBody: params.sourceIsSigned === false ? null : source.manifestBody,
            })),
          ),
        republish: ({ payload }: { readonly payload: Sent }) =>
          Effect.sync(() => {
            sent.push(payload);
            return { updates: [{ id: "promoted" }] };
          }),
      },
    };
    const services = Layer.mergeAll(
      NodeServices.layer,
      Layer.succeed(CliRuntime, {
        cwd: Effect.succeed(dir),
      } as unknown as typeof CliRuntime.Service),
      Layer.succeed(ConfigStore, {
        getBaseUrl: Effect.succeed(SERVER),
      } as unknown as typeof ConfigStore.Service),
      Layer.succeed(ApiClientService, {
        get: Effect.succeed(api),
      } as unknown as typeof ApiClientService.Service),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(params.serverConfig ?? { signedUpdateIds: true }),
            ),
          ),
        ),
      ),
    );
    return runUpdatePromote({
      updateId: SOURCE_ID,
      channel: "production",
      manifestBodyFile: file(params.files?.manifestBodyFile),
      signatureFile: file(params.files?.signatureFile),
      certificateChainFile: file(params.files?.certificateChainFile),
      privateKeyPath: file(params.files?.privateKeyPath),
    }).pipe(
      Effect.provide(services),
      Effect.result,
      Effect.map((result) => ({
        sent,
        message: result._tag === "Failure" ? result.failure.message : undefined,
      })),
    );
  });

const signedFiles = (manifest: string) => ({
  manifestBodyFile: manifest,
  signatureFile: "manifest.sig",
  certificateChainFile: "cert.pem",
});

describe(runUpdatePromote, () => {
  it.effect("promotes an unsigned update without asking what the server supports", () =>
    Effect.gen(function* () {
      const { sent } = yield* promote({ serverConfig: {} });
      expect(sent).toStrictEqual([{ sourceUpdateId: SOURCE_ID, destinationChannel: "production" }]);
    }),
  );

  it.effect("signs the source's manifest again under a new id with --private-key-path", () =>
    Effect.gen(function* () {
      const { sent, message } = yield* promote({ files: { privateKeyPath: "key.pem" } });
      expect(message).toBeUndefined();
      const [signed] = sent[0]?.signedUpdates ?? [];
      const manifest = JSON.parse(signed?.manifestBody ?? "{}") as {
        readonly id: string;
        readonly createdAt: string;
        readonly launchAsset: { readonly url: string };
      };
      expect(manifest.id).not.toBe(SOURCE_ID);
      expect(manifest.launchAsset.url).toBe(
        `${SERVER}/manifest/proj_example/bundle/${manifest.id}/launch-hash`,
      );
      expect(Date.parse(manifest.createdAt)).toBeGreaterThan(Date.parse("2026-01-01"));
      expect(signed).toMatchObject({
        sourceUpdateId: SOURCE_ID,
        signature: expect.stringMatching(/^sig=".+", keyid="main"/u),
        certificateChain: certificatePem,
      });
    }),
  );

  it.effect("refuses --private-key-path for a source without a stored manifest", () =>
    Effect.gen(function* () {
      const { sent, message } = yield* promote({
        files: { privateKeyPath: "key.pem" },
        sourceIsSigned: false,
      });
      expect(message).toContain("has no signed manifest");
      expect(sent).toStrictEqual([]);
    }),
  );

  it.effect("refuses --private-key-path together with signed files", () =>
    Effect.gen(function* () {
      const { sent, message } = yield* promote({
        files: { ...signedFiles("other-manifest.json"), privateKeyPath: "key.pem" },
      });
      expect(message).toContain("cannot be combined");
      expect(sent).toStrictEqual([]);
    }),
  );

  // Such a server stores a random row id, and every device then gets a 404.
  it.effect("refuses a manifest with its own id on a server that would not keep it", () =>
    Effect.gen(function* () {
      const resigned = yield* promote({
        files: { privateKeyPath: "key.pem" },
        serverConfig: {},
      });
      const fromFiles = yield* promote({
        files: signedFiles("other-manifest.json"),
        serverConfig: {},
      });
      expect(resigned.message).toContain("Upgrade the server");
      expect(fromFiles.message).toContain("Upgrade the server");
      expect([...resigned.sent, ...fromFiles.sent]).toStrictEqual([]);
    }),
  );

  it.effect("still sends the source's own manifest to such a server", () =>
    Effect.gen(function* () {
      const { sent } = yield* promote({ files: signedFiles("manifest.json"), serverConfig: {} });
      expect(sent).toHaveLength(1);
    }),
  );
});
