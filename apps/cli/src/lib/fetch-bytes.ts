import { Buffer } from "node:buffer";

import { Effect, FileSystem, Stream } from "effect";

import { UploadFailedError } from "./exit-codes";
import { formatCause } from "./format-error";
import { temporaryBeside } from "./temporary-path";
import { failWhenStalled, REQUEST_TIMEOUT } from "./transport-failure";

const request = (url: string, label: string): Effect.Effect<Response, UploadFailedError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: async (signal) => fetch(url, { signal }),
      catch: (cause) =>
        new UploadFailedError({ message: `Failed to request ${label}: ${formatCause(cause)}` }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new UploadFailedError({
              message: `Failed to request ${label}: no answer within ${REQUEST_TIMEOUT}.`,
            }),
          ),
      }),
    );
    if (!response.ok) {
      return yield* new UploadFailedError({
        message: `Failed to download ${label}: HTTP ${String(response.status)} ${response.statusText}`,
      });
    }
    return response;
  });

const bodyStream = (
  body: ReadableStream<Uint8Array>,
  label: string,
): Stream.Stream<Uint8Array, UploadFailedError> =>
  Stream.fromReadableStream({
    evaluate: () => body,
    onError: (cause) =>
      new UploadFailedError({ message: `Failed to read ${label} body: ${formatCause(cause)}` }),
  }).pipe(
    failWhenStalled(
      () =>
        new UploadFailedError({
          message: `Failed to read ${label} body: no data for ${REQUEST_TIMEOUT}.`,
        }),
    ),
  );

/**
 * Download a presigned/tokenized URL fully into memory, for small payloads and
 * for callers that hash the bytes. A file that only lands on disk goes through
 * {@link downloadToFile}. `label` names the payload in error messages, e.g.
 * "artifact" → "Failed to download artifact: …".
 */
export const fetchBytes = (url: string, label: string): Effect.Effect<Buffer, UploadFailedError> =>
  Effect.gen(function* () {
    const { body } = yield* request(url, label);
    return Buffer.concat(body === null ? [] : yield* Stream.runCollect(bodyStream(body, label)));
  });

/**
 * Stream a presigned/tokenized URL to `outputPath` and return its size, so an
 * artifact of any size costs one chunk of memory. The bytes go to a
 * `.partial` file of this run's own beside it, renamed when complete: a failed or interrupted
 * download never leaves a truncated file at `outputPath`, nor removes one that
 * was already there.
 */
export const downloadToFile = (params: {
  readonly url: string;
  readonly outputPath: string;
  readonly label: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const partialPath = temporaryBeside(params.outputPath, "partial");
    const { body } = yield* request(params.url, params.label);
    if (body === null) {
      return yield* new UploadFailedError({
        message: `Failed to download ${params.label}: the response has no body.`,
      });
    }
    yield* bodyStream(body, params.label).pipe(
      Stream.run(fs.sink(partialPath)),
      Effect.andThen(fs.rename(partialPath, params.outputPath)),
      Effect.onError(() => Effect.ignore(fs.remove(partialPath, { force: true }))),
    );
    return Number((yield* fs.stat(params.outputPath)).size);
  });
