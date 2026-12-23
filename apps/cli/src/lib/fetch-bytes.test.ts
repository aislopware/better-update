import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { RequestListener, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { UploadFailedError } from "./exit-codes";
import { downloadToFile } from "./fetch-bytes";

const tempDir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "fetch-bytes-test-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

const serve = (listener: RequestListener) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly url: string; readonly close: () => void }>((resume) => {
      const server = createServer(listener);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resume(
          Effect.succeed({
            url: `http://127.0.0.1:${port}/artifact`,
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

describe(downloadToFile, () => {
  it.live("streams the body to the path and returns its size", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* tempDir;
        const bytes = Buffer.alloc(300_000, "example ");
        const { url } = yield* serve((_request, response) => response.end(bytes));
        const outputPath = path.join(dir, "app.ipa");

        expect(yield* downloadToFile({ url, outputPath, label: "artifact" })).toBe(300_000);

        expect(readFileSync(outputPath).equals(bytes)).toBe(true);
        expect(readdirSync(dir)).toStrictEqual(["app.ipa"]);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.live("lets two downloads to one path both finish", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* tempDir;
        const bytes = Buffer.alloc(300_000, "example ");
        const waiting: ServerResponse[] = [];
        // Both bodies are under way before either one ends.
        const { url } = yield* serve((_request, response) => {
          response.write(bytes.subarray(0, 100_000));
          waiting.push(response);
          if (waiting.length === 2) {
            waiting.forEach((open) => open.end(bytes.subarray(100_000)));
          }
        });
        const outputPath = path.join(dir, "app.ipa");
        const download = downloadToFile({ url, outputPath, label: "artifact" });

        expect(yield* Effect.all([download, download], { concurrency: 2 })).toStrictEqual([
          300_000, 300_000,
        ]);

        expect(readFileSync(outputPath).equals(bytes)).toBe(true);
        expect(readdirSync(dir)).toStrictEqual(["app.ipa"]);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.live("leaves the previous file alone when the connection drops mid-body", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* tempDir;
        const { url } = yield* serve((_request, response) => {
          response.writeHead(200, { "content-length": "1000" });
          response.write("partial", () => response.destroy());
        });
        const outputPath = path.join(dir, "app.ipa");
        writeFileSync(outputPath, "previous");

        const error = yield* Effect.flip(downloadToFile({ url, outputPath, label: "artifact" }));

        expect(error).toBeInstanceOf(UploadFailedError);
        expect(error.message).toContain("Failed to read artifact body");
        expect(readFileSync(outputPath, "utf8")).toBe("previous");
        expect(readdirSync(dir)).toStrictEqual(["app.ipa"]);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.live("writes nothing for an error status", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* tempDir;
        const { url } = yield* serve((_request, response) => {
          response.writeHead(404).end("<Error>NoSuchKey</Error>");
        });
        const outputPath = path.join(dir, "app.ipa");

        const error = yield* Effect.flip(downloadToFile({ url, outputPath, label: "artifact" }));

        expect(error.message).toContain("Failed to download artifact: HTTP 404");
        expect(readdirSync(dir)).toStrictEqual([]);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.live("writes to a name as long as the filesystem allows", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* tempDir;
        const { url } = yield* serve((_request, response) => response.end("example"));
        const name = `${"a".repeat(251)}.ipa`;

        expect(
          yield* downloadToFile({ url, outputPath: path.join(dir, name), label: "artifact" }),
        ).toBe(7);

        expect(readdirSync(dir)).toStrictEqual([name]);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    ["the answer", 0, "Failed to request artifact: no answer within 60 seconds."],
    ["the rest of the body", 1, "Failed to read artifact body: no data for 60 seconds."],
  ] as const)("gives up when %s never comes", ([, partialFiles, message]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* tempDir;
        const { url } = yield* serve((_request, response) => {
          if (partialFiles > 0) {
            response.writeHead(200, { "content-length": "1000" });
            response.write("partial");
          }
        });
        const outputPath = path.join(dir, "app.ipa");
        const download = yield* Effect.forkChild(
          Effect.flip(downloadToFile({ url, outputPath, label: "artifact" })),
        );
        // Until the partial file is there, the limit that runs is the one on the answer.
        while (readdirSync(dir).length < partialFiles) {
          yield* Effect.promise(async () => nextTurn());
        }
        while (download.pollUnsafe() === undefined) {
          yield* TestClock.adjust("10 seconds");
          yield* Effect.promise(async () => nextTurn());
        }
        expect((yield* Fiber.join(download)).message).toBe(message);
        expect(readdirSync(dir)).toStrictEqual([]);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
