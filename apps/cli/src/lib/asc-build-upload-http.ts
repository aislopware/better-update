import { Clock, Duration, Effect } from "effect";

/**
 * HTTP half of the Build Upload API client: the authenticated JSON request and
 * the two delivery-state polls (file-level `assetDeliveryState`, then a short
 * fast-fail watch of the buildUpload's processing `state`). The upload flow in
 * `asc-build-upload.ts` composes these; parsing lives in
 * `asc-build-upload-parse.ts`.
 */
import type AppleUtils from "@expo/apple-utils";

import {
  AscBuildUploadError,
  BuildUploadFileResource,
  BuildUploadResource,
  decodeOr,
  explainBuildUploadFailure,
  isDeliveredFileState,
} from "./asc-build-upload-parse";
import { parseAscBody, sendAscRequest } from "./asc-rest";
import { printHuman } from "./output";

import type { FetchFn } from "./asc-build-upload-parse";
import type { OutputMode } from "./output-mode";

const FILE_POLL_INTERVAL_MS = 2000;
const FILE_POLL_TIMEOUT_MS = 60_000;
const BUILD_POLL_INTERVAL_MS = 5000;
/** Short fast-fail window only: Apple keeps processing after we return, and the
 * TestFlight config step (when requested) does the long wait. */
const BUILD_POLL_TIMEOUT_MS = 90_000;

// ── Authenticated JSON requests ──────────────────────────────────────────────

export interface AscJsonResponse {
  readonly status: number;
  readonly body: unknown;
}

export const requestJson = (params: {
  readonly token: AppleUtils.Token;
  readonly fetchFn: FetchFn;
  readonly method: "GET" | "POST" | "PATCH";
  readonly path: string;
  readonly body?: unknown;
  readonly step: string;
}): Effect.Effect<AscJsonResponse, AscBuildUploadError> =>
  Effect.tryPromise({
    try: async () => {
      const response = await sendAscRequest({
        jwt: await params.token.getToken(),
        fetchFn: params.fetchFn,
        method: params.method,
        url: `/v1${params.path}`,
        body: params.body,
      });
      return { status: response.status, body: parseAscBody(response.text) };
    },
    catch: (cause) =>
      new AscBuildUploadError({
        code: "ASC_BUILD_UPLOAD_REQUEST_FAILED",
        message: `${params.step} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        transient: true,
      }),
  });

/**
 * Start the clock when the poll runs, not when it is built: a caller may
 * compose it behind an upload that takes far longer than the whole window.
 */
const withDeadline = <Success, Failure, Requirements>(
  timeoutMillis: number,
  poll: (deadline: number) => Effect.Effect<Success, Failure, Requirements>,
): Effect.Effect<Success, Failure, Requirements> =>
  Clock.currentTimeMillis.pipe(Effect.flatMap((now) => poll(now + timeoutMillis)));

export const pollFileDelivery = (params: {
  readonly token: AppleUtils.Token;
  readonly fetchFn: FetchFn;
  readonly fileId: string;
}): Effect.Effect<void, AscBuildUploadError> =>
  withDeadline(FILE_POLL_TIMEOUT_MS, (deadline) => pollFileDeliveryRound(params, deadline, 0));

// One delivery-state probe, recursing until the file lands or the deadline
// passes. v4 dropped `Effect.iterate`; self-recursion is the idiomatic
// replacement and stays stack-safe because `Effect.gen` is trampolined.
const pollFileDeliveryRound = (
  params: {
    readonly token: AppleUtils.Token;
    readonly fetchFn: FetchFn;
    readonly fileId: string;
  },
  deadline: number,
  attempt: number,
): Effect.Effect<void, AscBuildUploadError> =>
  Effect.gen(function* () {
    if (attempt > 0) {
      yield* Effect.sleep(Duration.millis(FILE_POLL_INTERVAL_MS));
    }
    // The bytes are already delivered — a transient network/proxy blip (or an
    // HTML error body) must not fail the submit. Keep polling until the
    // deadline instead.
    const polled = yield* Effect.result(
      requestJson({
        token: params.token,
        fetchFn: params.fetchFn,
        method: "GET",
        path: `/buildUploadFiles/${params.fileId}?fields[buildUploadFiles]=assetDeliveryState`,
        step: "Build upload file poll",
      }).pipe(
        Effect.flatMap((response) =>
          decodeOr(BuildUploadFileResource, response.body, "Build upload file poll"),
        ),
      ),
    );
    if (polled._tag === "Failure") {
      if ((yield* Clock.currentTimeMillis) > deadline) {
        return yield* new AscBuildUploadError({
          code: "ASC_BUILD_UPLOAD_DELIVERY_TIMEOUT",
          message: `Timed out waiting for App Store Connect to acknowledge the uploaded file (${polled.failure.message}).`,
        });
      }
      return yield* pollFileDeliveryRound(params, deadline, attempt + 1);
    }
    const delivery = polled.success.data.attributes?.assetDeliveryState;
    const deliveryState = delivery === null ? undefined : delivery?.state;
    if (deliveryState === "FAILED") {
      return yield* new AscBuildUploadError({
        code: "ASC_BUILD_UPLOAD_DELIVERY_FAILED",
        message: `App Store Connect rejected the uploaded file: ${explainBuildUploadFailure((delivery === null ? undefined : delivery?.errors) ?? [])}`,
      });
    }
    if (isDeliveredFileState(deliveryState)) {
      return;
    }
    if ((yield* Clock.currentTimeMillis) > deadline) {
      return yield* new AscBuildUploadError({
        code: "ASC_BUILD_UPLOAD_DELIVERY_TIMEOUT",
        message: "Timed out waiting for App Store Connect to acknowledge the uploaded file.",
      });
    }
    return yield* pollFileDeliveryRound(params, deadline, attempt + 1);
  });

/**
 * Briefly watch the buildUpload's processing state to fast-fail obvious
 * rejects (closed version train, too-old SDK…). Still-processing after the
 * window is success — Apple keeps working and the TestFlight config step (when
 * requested) does the long wait, exactly like the altool path.
 */
export const pollBuildUploadState = (params: {
  readonly token: AppleUtils.Token;
  readonly fetchFn: FetchFn;
  readonly buildUploadId: string;
}): Effect.Effect<void, AscBuildUploadError, OutputMode> =>
  withDeadline(BUILD_POLL_TIMEOUT_MS, (deadline) => pollBuildUploadStateRound(params, deadline, 0));

// One processing-state probe, recursing (rather than looping via v3's
// `Effect.iterate`) until the build resolves or the fast-fail window closes.
const pollBuildUploadStateRound = (
  params: {
    readonly token: AppleUtils.Token;
    readonly fetchFn: FetchFn;
    readonly buildUploadId: string;
  },
  deadline: number,
  attempt: number,
): Effect.Effect<void, AscBuildUploadError, OutputMode> =>
  Effect.gen(function* () {
    if (attempt > 0) {
      yield* Effect.sleep(Duration.millis(BUILD_POLL_INTERVAL_MS));
    }
    // This watch is best-effort fast-fail only — a transient request failure
    // just keeps polling until the benign deadline branch.
    const polled = yield* Effect.result(
      requestJson({
        token: params.token,
        fetchFn: params.fetchFn,
        method: "GET",
        path: `/buildUploads/${params.buildUploadId}?fields[buildUploads]=state`,
        step: "Build upload state poll",
      }).pipe(
        Effect.flatMap((response) =>
          decodeOr(BuildUploadResource, response.body, "Build upload state poll"),
        ),
      ),
    );
    if (polled._tag === "Failure" && (yield* Clock.currentTimeMillis) <= deadline) {
      return yield* pollBuildUploadStateRound(params, deadline, attempt + 1);
    }
    const uploadState =
      polled._tag === "Failure" ? undefined : polled.success.data.attributes?.state;
    if (uploadState?.state === "FAILED") {
      return yield* new AscBuildUploadError({
        code: "ASC_BUILD_UPLOAD_PROCESSING_FAILED",
        message: `App Store Connect rejected the build: ${explainBuildUploadFailure(uploadState.errors ?? [])}`,
      });
    }
    if (uploadState?.state === "COMPLETE") {
      return;
    }
    if ((yield* Clock.currentTimeMillis) > deadline) {
      return yield* printHuman(
        "App Store Connect is still processing the build (this can take a while; failures are also emailed by Apple).",
      );
    }
    return yield* pollBuildUploadStateRound(params, deadline, attempt + 1);
  });
