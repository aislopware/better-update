import { FileSystem, Context, Effect, Layer, Schedule } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { PresignedUrlExpiredError, UploadFailedError } from "../lib/exit-codes";
import { fetchWithContentLength } from "../lib/fetch-content-length";
import { formatCause } from "../lib/format-error";
import { ERROR_BODY_TIMEOUT } from "../lib/transport-failure";

const EXPIRY_SAFETY_MARGIN_MS = 30_000;

/**
 * The slowest upload that still counts as moving, low because several files share the
 * link. `fetch` takes a megabyte or two of the body before any of it is sent, so its
 * progress cannot be told. This is the outer limit: Bun itself gives up on a
 * connection that has taken no bytes from it for about five minutes.
 */
const MIN_BYTES_PER_SECOND = 1024;
const STALL_GRACE_MS = 60_000;

/** How long one attempt to upload `byteSize` bytes may take. */
const uploadTimeoutMs = (byteSize: number): number =>
  STALL_GRACE_MS + Math.ceil((byteSize / MIN_BYTES_PER_SECOND) * 1000);

export interface PutToPresignedUrlInput {
  readonly url: string;
  readonly filePath: string;
  readonly byteSize: number;
  readonly expiresAt: string;
  readonly headers?: Record<string, string>;
}

export class PresignedUploadClient extends Context.Service<
  PresignedUploadClient,
  {
    readonly putToPresignedUrl: (
      input: PutToPresignedUrlInput,
    ) => Effect.Effect<void, PresignedUrlExpiredError | UploadFailedError>;
  }
>()("cli/PresignedUploadClient") {}

export const PresignedUploadClientLive = Layer.effect(
  PresignedUploadClient,
  Effect.gen(function* () {
    // A presigned PUT writes fixed bytes to a fixed key, so unlike the management
    // API it is safe to repeat after an error response too. An expired URL
    // answers 403, which is not transient.
    const httpClient = yield* HttpClient.HttpClient;
    const clientFor = (byteSize: number) =>
      HttpClient.retryTransient(HttpClient.timeout(httpClient, uploadTimeoutMs(byteSize)), {
        retryOn: "errors-and-responses",
        times: 4,
        schedule: Schedule.exponential("500 millis", 2).pipe(
          Schedule.while(HttpClient.retryAfterAtMost("30 seconds")),
        ),
      });
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      putToPresignedUrl: ({
        url,
        filePath,
        byteSize,
        expiresAt,
        headers,
      }: PutToPresignedUrlInput) =>
        Effect.gen(function* () {
          const now = Date.now();
          const expiryMs = new Date(expiresAt).getTime();
          if (Number.isNaN(expiryMs) || now > expiryMs - EXPIRY_SAFETY_MARGIN_MS) {
            return yield* new PresignedUrlExpiredError({
              message: `Presigned upload URL expired or too close to expiry (expiresAt=${expiresAt}).`,
            });
          }

          const { size } = yield* fileSystem.stat(filePath).pipe(
            Effect.mapError(
              (cause) =>
                new UploadFailedError({
                  message: `Failed to read artifact for upload: ${String(cause)}`,
                }),
            ),
          );
          if (size !== BigInt(byteSize)) {
            return yield* new UploadFailedError({
              message: `${filePath} changed before its upload: expected ${byteSize} bytes, found ${size}.`,
            });
          }

          const request = HttpClientRequest.put(url).pipe(
            HttpClientRequest.bodyStream(fileSystem.stream(filePath), { contentLength: byteSize }),
            // After the body, so the signed content-type wins over its default.
            HttpClientRequest.setHeaders({ ...headers }),
          );

          const response = yield* clientFor(byteSize)
            .execute(request)
            .pipe(
              Effect.provideService(FetchHttpClient.Fetch, fetchWithContentLength(byteSize)),
              Effect.mapError(
                (cause) =>
                  new UploadFailedError({
                    message: `HTTP request to presigned URL failed: ${formatCause(cause)}`,
                  }),
              ),
            );

          if (response.status < 200 || response.status >= 300) {
            const body = yield* response.text.pipe(
              Effect.timeout(ERROR_BODY_TIMEOUT),
              Effect.orElseSucceed(() => ""),
            );
            return yield* new UploadFailedError({
              message: `Presigned URL upload failed with status ${response.status}: ${body}`,
            });
          }
          return undefined;
        }),
    };
  }),
);
