import { createHash } from "node:crypto";

import { Cause, FileSystem, Context, Effect, Layer, Schedule, Stream } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

import { BaseDownloadError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { sha256Namespaced } from "../lib/sha256";
import { failWhenStalled, REQUEST_TIMEOUT } from "../lib/transport-failure";

export interface DownloadToFileInput {
  /** Fully-qualified URL to GET the exact base bundle bytes. */
  readonly url: string;
  /** Where to write the downloaded bytes. */
  readonly outPath: string;
  /**
   * Expected namespaced launch-asset hash (the `launchAssetHash` from the
   * patch-base candidate, == the R2 `assets/{hash}` key the device fetches).
   * The base bytes MUST be byte-identical to what devices have; we recompute
   * the namespaced hash and verify rather than assume, so a CDN/route surprise
   * can never poison a patch. Launch bundles are always application/javascript.
   */
  readonly expectedLaunchAssetHash: string;
  /** Extra request headers (the patch-base marker, see PATCH_BASE_FETCH_HEADER). */
  readonly headers?: Readonly<Record<string, string>>;
}

/** Launch bundles are always served as application/javascript (see expo-export). */
export const LAUNCH_CONTENT_TYPE = "application/javascript";

const isStalled = ({ reason }: HttpClientError.HttpClientError): boolean =>
  "cause" in reason && Cause.isTimeoutError(reason.cause);

/**
 * `isTransientError`, plus a body that broke off after its headers arrived. Not a stall:
 * the update is live by now, and trying again would keep the publish waiting for minutes.
 */
const isInterruptedDownload = (error: HttpClientError.HttpClientError): boolean =>
  !isStalled(error) && (HttpClient.isTransientError(error) || error.reason._tag === "DecodeError");

/** The whole body, however long it takes, as long as bytes keep coming. */
const readBody = (response: HttpClientResponse.HttpClientResponse) =>
  response.stream.pipe(
    failWhenStalled(
      () =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request: response.request,
            cause: new Cause.TimeoutError(),
            description: `no data for ${REQUEST_TIMEOUT}`,
          }),
        }),
    ),
    Stream.runCollect,
    Effect.map((chunks) => Buffer.concat(chunks)),
  );

export interface DownloadResult {
  readonly byteSize: number;
}

// GET analog of PresignedUploadClient. No CLI download path existed before the
// patch pipeline; this streams a URL body to a temp file and verifies its
// SHA-256 against the expected base launch-asset content hash.
export class PresignedDownloadClient extends Context.Service<
  PresignedDownloadClient,
  {
    readonly downloadToFile: (
      input: DownloadToFileInput,
    ) => Effect.Effect<DownloadResult, BaseDownloadError>;
  }
>()("cli/PresignedDownloadClient") {}

export const PresignedDownloadClientLive = Layer.effect(
  PresignedDownloadClient,
  Effect.gen(function* () {
    const client = HttpClient.timeout(yield* HttpClient.HttpClient, REQUEST_TIMEOUT);
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      downloadToFile: ({ url, outPath, expectedLaunchAssetHash, headers }: DownloadToFileInput) =>
        Effect.gen(function* () {
          // The retry covers the body read as well: that is where a long download
          // is most likely to lose its connection.
          const buffer = yield* client
            .execute(HttpClientRequest.get(url, headers === undefined ? undefined : { headers }))
            .pipe(
              Effect.flatMap(HttpClientResponse.filterStatusOk),
              Effect.flatMap(readBody),
              Effect.retry({
                while: isInterruptedDownload,
                times: 4,
                schedule: Schedule.exponential("500 millis", 2),
              }),
              Effect.mapError(
                (cause) =>
                  new BaseDownloadError({
                    message:
                      cause.reason._tag === "StatusCodeError"
                        ? `Base download failed with status ${cause.reason.response.status} for ${url}.`
                        : `Base download failed: ${formatCause(cause)}`,
                  }),
              ),
            );
          const contentSha256Hex = createHash("sha256").update(buffer).digest("hex");
          const actualLaunchHash = sha256Namespaced(LAUNCH_CONTENT_TYPE, contentSha256Hex);
          if (actualLaunchHash !== expectedLaunchAssetHash) {
            return yield* new BaseDownloadError({
              message: `Base bundle hash mismatch for ${url}: expected launch asset hash ${expectedLaunchAssetHash}, got ${actualLaunchHash}. Refusing to diff against non-identical base bytes.`,
            });
          }

          yield* fileSystem.writeFile(outPath, buffer).pipe(
            Effect.mapError(
              (cause) =>
                new BaseDownloadError({
                  message: `Failed to write base bundle to ${outPath}: ${String(cause)}`,
                }),
            ),
          );

          return { byteSize: buffer.byteLength } as const satisfies DownloadResult;
        }),
    };
  }),
);
