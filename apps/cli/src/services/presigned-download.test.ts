import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import type { HttpClientRequest } from "effect/http";

import { sha256Namespaced } from "../lib/sha256";
import { PresignedDownloadClient, PresignedDownloadClientLive } from "./presigned-download";

const BASE_BYTES = Buffer.from("console.log('base bundle');");
const BASE_HASH = sha256Namespaced(
  "application/javascript",
  createHash("sha256").update(BASE_BYTES).digest("hex"),
);

/** Answers every GET with the base bytes and keeps the request for assertions. */
const capturingClient = (captured: HttpClientRequest.HttpClientRequest[]) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      captured.push(request);
      return Effect.sync(() => HttpClientResponse.fromWeb(request, new Response(BASE_BYTES)));
    }),
  );

const download = (headers: Readonly<Record<string, string>> | undefined) => {
  const captured: HttpClientRequest.HttpClientRequest[] = [];
  const dir = mkdtempSync(path.join(tmpdir(), "presigned-download-test-"));
  const outPath = path.join(dir, "base.bundle");
  const effect = Effect.gen(function* () {
    const client = yield* PresignedDownloadClient;
    return yield* client.downloadToFile({
      url: "https://updates.example.com/manifest/proj_1/bundle/u1/hash",
      outPath,
      expectedLaunchAssetHash: BASE_HASH,
      ...(headers === undefined ? {} : { headers }),
    });
  }).pipe(
    Effect.provide(
      PresignedDownloadClientLive.pipe(
        Layer.provide(Layer.mergeAll(NodeFileSystem.layer, capturingClient(captured))),
      ),
    ),
    Effect.tap(() => Effect.sync(() => expect(readFileSync(outPath)).toStrictEqual(BASE_BYTES))),
    Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))),
  );
  return { effect, captured };
};

describe("patch-base download client", () => {
  // The patch phase marks its base fetch so the server's delivery analytics
  // skip it; the marker only helps if it actually goes over the wire.
  it.effect("sends the given headers with the GET", () => {
    const { effect, captured } = download({ "better-update-fetch-purpose": "patch-base" });
    return Effect.gen(function* () {
      expect(yield* effect).toStrictEqual({ byteSize: BASE_BYTES.byteLength });
      expect(captured[0]?.headers["better-update-fetch-purpose"]).toBe("patch-base");
    });
  });

  it.effect("sends no extra header when none is given", () => {
    const { effect, captured } = download(undefined);
    return Effect.gen(function* () {
      yield* effect;
      expect(captured[0]?.headers["better-update-fetch-purpose"]).toBeUndefined();
    });
  });
});
