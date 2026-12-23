import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import type { HttpClientRequest } from "effect/http";

import { UploadFailedError } from "../lib/exit-codes";
import { PresignedUploadClient, PresignedUploadClientLive } from "./presigned-upload";

const tempFile = Effect.acquireRelease(
  Effect.sync(() => {
    const dir = mkdtempSync(path.join(tmpdir(), "presigned-upload-test-"));
    return { dir, file: path.join(dir, "artifact.bin") };
  }),
  ({ dir }) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

const put = (input: {
  readonly url: string;
  readonly filePath: string;
  readonly byteSize: number;
}) =>
  Effect.gen(function* () {
    const client = yield* PresignedUploadClient;
    yield* client.putToPresignedUrl({
      ...input,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      headers: { "content-type": "application/x-signed" },
    });
  });

const liveWith = (http: Layer.Layer<HttpClient.HttpClient>) =>
  PresignedUploadClientLive.pipe(Layer.provide(Layer.mergeAll(NodeFileSystem.layer, http)));

interface Received {
  readonly headers: IncomingHttpHeaders;
  readonly bytes: Buffer;
}

/** A store that answers the given statuses in turn and keeps what it received. */
const store = (statuses: readonly number[]) =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly url: string;
      readonly received: Received[];
      readonly close: () => void;
    }>((resume) => {
      const received: Received[] = [];
      const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          received.push({ headers: request.headers, bytes: Buffer.concat(chunks) });
          response.writeHead(statuses[received.length - 1] ?? 200).end();
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resume(
          Effect.succeed({
            url: `http://127.0.0.1:${port}/key`,
            received,
            close: () => {
              server.closeAllConnections();
              server.close();
            },
          }),
        );
      });
    }),
    ({ close }) => Effect.sync(close),
  );

describe("PresignedUploadClient on the wire", () => {
  // R2 answers 411 to a chunked body, and the signature covers the content type.
  it.live.each([300_000, 0])("frames a file of %i bytes with Content-Length", (size) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { file } = yield* tempFile;
        const bytes = Buffer.alloc(size, "example ");
        writeFileSync(file, bytes);
        const { url, received } = yield* store([200]);

        yield* put({ url, filePath: file, byteSize: size });

        expect(received).toHaveLength(1);
        expect(received[0]?.headers["content-length"]).toBe(String(size));
        expect(received[0]?.headers["transfer-encoding"]).toBeUndefined();
        expect(received[0]?.headers["content-type"]).toBe("application/x-signed");
        expect(received[0]?.bytes.equals(bytes)).toBe(true);
      }),
    ).pipe(Effect.provide(liveWith(FetchHttpClient.layer))),
  );

  it.live("sends the whole file again after a 503", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { file } = yield* tempFile;
        writeFileSync(file, "hello world");
        const { url, received } = yield* store([503, 200]);

        yield* put({ url, filePath: file, byteSize: 11 });

        expect(received.map((request) => request.bytes.toString())).toStrictEqual([
          "hello world",
          "hello world",
        ]);
      }),
    ).pipe(Effect.provide(liveWith(FetchHttpClient.layer))),
  );
});

describe("PresignedUploadClient failures", () => {
  const counting = (
    answer: (
      request: HttpClientRequest.HttpClientRequest,
      attempt: number,
    ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>,
  ) => {
    const calls: string[] = [];
    const layer = liveWith(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          calls.push(request.method);
          return answer(request, calls.length);
        }),
      ),
    );
    return { calls, layer };
  };
  const status = (request: HttpClientRequest.HttpClientRequest, code: number) =>
    Effect.sync(() => HttpClientResponse.fromWeb(request, new Response("body", { status: code })));

  it.live("retries a dropped connection", () => {
    const { calls, layer } = counting((request, attempt) =>
      attempt === 1
        ? Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            }),
          )
        : status(request, 200),
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const { file } = yield* tempFile;
        writeFileSync(file, "hello world");
        yield* put({ url: "https://r2.example.com/key", filePath: file, byteSize: 11 });
        expect(calls).toStrictEqual(["PUT", "PUT"]);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("sends the file again when an upload stalls, in the time its size allows", () => {
    const { calls, layer } = counting((request, attempt) =>
      attempt === 1 ? Effect.never : status(request, 200),
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const { file } = yield* tempFile;
        // 100 seconds at 1 KiB/s, the slowest rate that counts as moving, after the grace
        // minute: four files at a time over a 5 KB/s link still get through.
        const byteSize = 100 * 1024;
        writeFileSync(file, Buffer.alloc(byteSize));
        const upload = yield* Effect.forkChild(
          put({ url: "https://r2.example.com/key", filePath: file, byteSize }),
        );
        while (calls.length === 0) {
          yield* Effect.promise(async () => nextTurn());
        }
        yield* TestClock.adjust("159 seconds");
        expect(calls).toStrictEqual(["PUT"]);
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(upload);
        expect(calls).toStrictEqual(["PUT", "PUT"]);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("sends a refused upload once: an expired URL never starts working", () => {
    const { calls, layer } = counting((request) => status(request, 403));
    return Effect.scoped(
      Effect.gen(function* () {
        const { file } = yield* tempFile;
        writeFileSync(file, "hello world");
        const error = yield* Effect.flip(
          put({ url: "https://r2.example.com/key", filePath: file, byteSize: 11 }),
        );
        expect(error).toBeInstanceOf(UploadFailedError);
        expect(error.message).toContain("status 403");
        expect(calls).toStrictEqual(["PUT"]);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("reports a refusal whose body never arrives", () => {
    const { layer } = counting((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(request, new Response(new ReadableStream(), { status: 403 })),
      ),
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const { file } = yield* tempFile;
        writeFileSync(file, "hello world");
        const upload = yield* Effect.forkChild(
          Effect.flip(put({ url: "https://r2.example.com/key", filePath: file, byteSize: 11 })),
        );
        while (upload.pollUnsafe() === undefined) {
          yield* Effect.promise(async () => nextTurn());
          yield* TestClock.adjust("1 second");
        }
        expect((yield* Fiber.join(upload)).message).toContain("status 403");
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("sends nothing when the file is missing or is not the size it was hashed at", () => {
    const { calls, layer } = counting((request) => status(request, 200));
    return Effect.scoped(
      Effect.gen(function* () {
        const { file } = yield* tempFile;
        const upload = put({ url: "https://r2.example.com/key", filePath: file, byteSize: 11 });
        expect((yield* Effect.flip(upload)).message).toContain("Failed to read artifact");
        writeFileSync(file, "hello");
        expect((yield* Effect.flip(upload)).message).toContain("expected 11 bytes, found 5");
        expect(calls).toStrictEqual([]);
      }),
    ).pipe(Effect.provide(layer));
  });
});
