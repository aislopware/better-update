import { ManagementApi } from "@better-update/api";
import { Effect } from "effect";
import { FetchHttpClient, HttpClientError } from "effect/http";
import { HttpApiClient } from "effect/http-api";

const makeClient = (baseUrl: string) =>
  Effect.runSync(
    HttpApiClient.make(ManagementApi, { baseUrl }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

export type ApiClient = ReturnType<typeof makeClient>;

const api: { baseUrl: string; client: ApiClient | undefined } = { baseUrl: "", client: undefined };

/** Built on first use and kept: building walks every endpoint, on the main thread. */
const getClient = (): ApiClient => {
  api.client ??= makeClient(api.baseUrl);
  return api.client;
};

/**
 * Configures the absolute base URL used when issuing typed API requests.
 * Called once at app startup, before any query fires, with the host SPA's
 * `VITE_API_URL` (apps/web calls into this package).
 *
 * Defaults to an empty string, which resolves fetch calls against the
 * current page origin — useful for Vite dev proxying `/api/*` to the
 * server worker.
 */
export const configureApiBaseUrl = (baseUrl: string): void => {
  api.baseUrl = baseUrl;
  api.client = undefined;
};

export const runApi = async <Success, Failure>(
  fn: (api: ApiClient) => Effect.Effect<Success, Failure>,
  signal?: AbortSignal,
): Promise<Success> =>
  Effect.runPromise(
    Effect.suspend(() => fn(getClient())).pipe(
      // Read per request, so it need not be there when the client is built.
      Effect.provideService(FetchHttpClient.RequestInit, {
        credentials: "include",
      }),
    ),
    signal ? { signal } : undefined,
  )
    // Rejections must always be real Errors: a falsy reject (e.g. an aborted
    // fetch racing a route transition) slips past truthy `if (error)` checks
    // in TanStack Router/Query and blanks the page. Effect v4 rejects with the
    // squashed cause — the tagged API error itself, which extends Error — so
    // typed failures pass through untouched for getTypedApiError.
    .catch((error: unknown) => {
      // eslint-disable-next-line functional/no-throw-statements -- rejection is TanStack Query's error channel; coerce non-Error rejects so CatchBoundary's truthy check renders
      throw error instanceof Error
        ? error
        : new Error("API request failed with a non-Error value", { cause: error });
    });

/**
 * The `_tag` and `message` of a `runApi` rejection, or null for anything
 * untagged. Effect v4 rejects with the squashed cause, the tagged error value
 * itself: a declared `Conflict` / `NotFound` / `BadRequest`, but also Effect's own
 * `HttpClientError` (see `isTransientApiError`) and `SchemaError`.
 *
 * `UnknownError` is intentionally skipped: it's the wrapper Effect uses when a
 * `tryPromise` lacks a `catch` mapper, and its `message` is generic. The real
 * error lives in `cause` and is handled by `getApiError`.
 */
export const getTypedApiError = (
  error: unknown,
): { readonly _tag: string; readonly message: string } | null => {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    "message" in error &&
    error._tag !== "UnknownError"
  ) {
    return { _tag: String(error._tag), message: String(error.message) };
  }
  return null;
};

/**
 * Whether the same read may succeed a moment later: the request never got an
 * answer, or the server was overloaded or failing. An error the API declares,
 * and a response it cannot decode, stay the same on a retry.
 */
export const isTransientApiError = (error: unknown): boolean => {
  if (!HttpClientError.isHttpClientError(error)) {
    return false;
  }
  const status = error.response?.status;
  return status === undefined
    ? error.reason._tag === "TransportError"
    : status === 429 || status >= 500;
};

/** Effect's text names the method and the URL, which mean nothing in a toast. */
const describeHttpClientError = (error: HttpClientError.HttpClientError): string => {
  if (error.response !== undefined) {
    return `The server returned an unexpected response (${error.response.status}).`;
  }
  return error.reason._tag === "TransportError"
    ? "Could not reach the server. Check your connection and try again."
    : error.message;
};

const extractMessage = (value: unknown): string | null => {
  if (value instanceof Error) {
    return value.message;
  }
  if (typeof value === "object" && value !== null && "message" in value) {
    const { message } = value;
    return typeof message === "string" ? message : null;
  }
  return null;
};

export const getApiError = (error: unknown): string => {
  if (HttpClientError.isHttpClientError(error)) {
    return describeHttpClientError(error);
  }
  const typed = getTypedApiError(error);
  if (typed) {
    return typed.message;
  }
  // `Cause.UnknownError` wrapper (an unmapped tryPromise rejection) — dig into
  // its cause for the real error message.
  const fromCause =
    typeof error === "object" && error !== null && "cause" in error
      ? extractMessage(error.cause)
      : null;
  if (fromCause !== null) {
    return fromCause;
  }
  const fromError = extractMessage(error);
  if (fromError !== null) {
    return fromError;
  }
  return "An unexpected error occurred";
};
