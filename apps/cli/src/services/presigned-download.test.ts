import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Fiber, Layer, Result } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import type { HttpClientRequest } from "effect/http";

import { BaseDownloadError } from "../lib/exit-codes";
import { sha256Namespaced } from "../lib/sha256";
import { PresignedDownloadClient, PresignedDownloadClientLive } from "./presigned-download";

const BASE_BYTES = Buffer.from("console.log('base bundle');");
const BASE_HASH = sha256Namespaced(
  "application/javascript",
  createHash("sha256").update(BASE_BYTES).digest("hex"),
);

/** Answers the GETs with `respond(attempt)` and keeps the requests for assertions. */
const capturingClient = (
  captured: HttpClientRequest.HttpClientRequest[],
  respond: (attempt: number) => Response,
) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      captured.push(request);
      return Effect.sync(() => HttpClientResponse.fromWeb(request, respond(captured.length)));
    }),
  );

const okResponse = () => new Response(BASE_BYTES);

/** A body whose connection drops after the first bytes. */
const brokenResponse = () =>
  new Response(
    new ReadableStream({
      start: (controller) => {
        controller.enqueue(BASE_BYTES.subarray(0, 5));
      },
      pull: (controller) => {
        controller.error(new Error("connection reset"));
      },
    }),
  );

const download = (
  options: {
    readonly headers?: Readonly<Record<string, string>>;
    readonly expectedHash?: string;
    readonly respond?: (attempt: number) => Response;
  } = {},
) => {
  const captured: HttpClientRequest.HttpClientRequest[] = [];
  const dir = mkdtempSync(path.join(tmpdir(), "presigned-download-test-"));
  const outPath = path.join(dir, "base.bundle");
  const effect = Effect.gen(function* () {
    const client = yield* PresignedDownloadClient;
    const outcome = yield* Effect.result(
      client.downloadToFile({
        url: "https://updates.example.com/manifest/proj_1/bundle/u1/hash",
        outPath,
        expectedLaunchAssetHash: options.expectedHash ?? BASE_HASH,
        ...(options.headers === undefined ? {} : { headers: options.headers }),
      }),
    );
    return { outcome, written: existsSync(outPath) ? readFileSync(outPath) : undefined };
  }).pipe(
    Effect.provide(
      PresignedDownloadClientLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeFileSystem.layer,
            capturingClient(captured, options.respond ?? okResponse),
          ),
        ),
      ),
    ),
    Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))),
  );
  return { effect, captured };
};

const downloaded = {
  outcome: Result.succeed({ byteSize: BASE_BYTES.byteLength }),
  written: BASE_BYTES,
};

describe("patch-base download client", () => {
  // The patch phase marks its base fetch so the server's delivery analytics
  // skip it; the marker only helps if it actually goes over the wire.
  it.effect("sends the given headers with the GET", () => {
    const { effect, captured } = download({
      headers: { "better-update-fetch-purpose": "patch-base" },
    });
    return Effect.gen(function* () {
      expect(yield* effect).toStrictEqual(downloaded);
      expect(captured[0]?.headers["better-update-fetch-purpose"]).toBe("patch-base");
    });
  });

  it.effect("sends no extra header when none is given", () => {
    const { effect, captured } = download();
    return Effect.gen(function* () {
      expect(yield* effect).toStrictEqual(downloaded);
      expect(captured[0]?.headers["better-update-fetch-purpose"]).toBeUndefined();
    });
  });

  // A patch built from other bytes than the device holds would brick the update.
  it.effect("refuses bytes that are not the expected launch asset, without a retry", () => {
    const { effect, captured } = download({ expectedHash: "another-hash" });
    return Effect.gen(function* () {
      const { outcome, written } = yield* effect;
      const error = Result.getOrThrow(Result.flip(outcome));
      expect(error).toBeInstanceOf(BaseDownloadError);
      expect(error.message).toContain("hash mismatch");
      expect(written).toBeUndefined();
      expect(captured).toHaveLength(1);
    });
  });

  it.effect("refuses an error status even when its body matches the hash", () => {
    const { effect, captured } = download({
      respond: () => new Response(BASE_BYTES, { status: 404 }),
    });
    return Effect.gen(function* () {
      const { outcome, written } = yield* effect;
      const error = Result.getOrThrow(Result.flip(outcome));
      expect(error).toBeInstanceOf(BaseDownloadError);
      expect(error.message).toContain("status 404");
      expect(written).toBeUndefined();
      expect(captured).toHaveLength(1);
    });
  });

  it.live.each([
    ["a 503", () => new Response(null, { status: 503 })],
    ["a body that breaks off", brokenResponse],
  ] as const)("downloads again after %s", ([, firstResponse]) => {
    const { effect, captured } = download({
      respond: (attempt) => (attempt === 1 ? firstResponse() : okResponse()),
    });
    return Effect.gen(function* () {
      expect(yield* effect).toStrictEqual(downloaded);
      expect(captured).toHaveLength(2);
    });
  });

  /** These pieces come `seconds` apart. The rest follows at once, unless the body is `cut`. */
  const piecewise = (starts: readonly number[], seconds: number, cut: boolean) =>
    Effect.gen(function* () {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const { effect, captured } = download({ respond: () => new Response(readable) });
      const running = yield* Effect.forkChild(effect);
      const settle = Effect.promise(async () => {
        for (let turn = 0; turn < 20; turn += 1) {
          await nextTurn();
        }
      });
      for (const start of starts) {
        yield* Effect.promise(async () => writer.write(BASE_BYTES.subarray(start, start + 5)));
        yield* settle;
        yield* TestClock.adjust(`${seconds} seconds`);
      }
      if (!cut) {
        yield* Effect.promise(async () => writer.write(BASE_BYTES.subarray(starts.length * 5)));
        yield* Effect.promise(async () => writer.close());
      }
      return { ...(yield* Fiber.join(running)), attempts: captured.length };
    });

  it.effect("takes its time as long as bytes keep coming", () =>
    Effect.gen(function* () {
      expect(yield* piecewise([0, 5, 10], 50, false)).toStrictEqual({ ...downloaded, attempts: 1 });
    }),
  );

  // The update is live by then, so waiting again would only hold back the result.
  it.effect("gives up on a body that stalls, without a retry", () =>
    Effect.gen(function* () {
      const { outcome, written, attempts } = yield* piecewise([0], 60, true);
      const error = Result.getOrThrow(Result.flip(outcome));
      expect(error).toBeInstanceOf(BaseDownloadError);
      expect(error.message).toContain("no data for 60 seconds");
      expect(written).toBeUndefined();
      expect(attempts).toBe(1);
    }),
  );
});
