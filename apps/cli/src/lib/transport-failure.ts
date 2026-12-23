import { isRecord } from "@better-update/type-guards";
import { Cause, Console, Effect, Stream } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

/**
 * How long to wait for one answer of the server, or for the next bytes of a download.
 * Without it Bun's fetch gives up only after about five minutes.
 */
export const REQUEST_TIMEOUT = "60 seconds";

/** An error body is short; one that stalls must not hold back the status. */
export const ERROR_BODY_TIMEOUT = "5 seconds";

/**
 * Read the body with the headers; the response keeps it. A success answer that breaks
 * off counts as a lost connection, since what the server did is just as unknown. An
 * error answer stands on its status alone, so there an unreadable body is left out.
 */
const readWholeAnswer = (response: HttpClientResponse.HttpClientResponse) =>
  response.status >= 200 && response.status < 300
    ? response.text.pipe(
        Effect.as(response),
        Effect.mapError(
          ({ request, reason }) =>
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: "cause" in reason ? reason.cause : reason,
              }),
            }),
        ),
      )
    : response.text.pipe(
        Effect.timeout(ERROR_BODY_TIMEOUT),
        Effect.as(response),
        Effect.orElseSucceed(() =>
          HttpClientResponse.fromWeb(
            response.request,
            new Response(null, { status: response.status, headers: response.headers }),
          ),
        ),
      );

/** Give each request {@link REQUEST_TIMEOUT} for its whole answer. For small answers only. */
export const withRequestTimeout = (client: HttpClient.HttpClient): HttpClient.HttpClient =>
  client.pipe(
    HttpClient.transform((attempt) => attempt.pipe(Effect.flatMap(readWholeAnswer))),
    HttpClient.timeout(REQUEST_TIMEOUT),
  );

/** End a download that brings no bytes for {@link REQUEST_TIMEOUT}; a slow one may take its time. */
export const failWhenStalled = <Failure>(onStalled: () => Failure) =>
  Stream.timeoutOrElse({
    duration: REQUEST_TIMEOUT,
    orElse: () => Stream.fail(onStalled()),
  });

/** Failures from before the request left this machine: a closed port, an unknown host name. */
const UNSENT_CODES: ReadonlySet<string> = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/** A certificate the client does not accept. */
const CERTIFICATE_CODE = /CERT|^UNABLE_TO_VERIFY/u;

/** What Bun adds to its fetch errors, of no use in a CLI message. */
const FETCH_ADVICE =
  / For more information, pass `verbose: true` in the second argument to fetch\(\)$/u;

const transportCause = (error: HttpClientError.HttpClientError): unknown =>
  error.reason._tag === "TransportError" ? error.reason.cause : undefined;

const causeCode = (error: HttpClientError.HttpClientError): string => {
  const cause = transportCause(error);
  return isRecord(cause) && typeof cause["code"] === "string" ? cause["code"] : "";
};

const isCertificateRefused = (error: HttpClientError.HttpClientError): boolean =>
  CERTIFICATE_CODE.test(causeCode(error));

const isUnsent = (error: HttpClientError.HttpClientError): boolean =>
  isCertificateRefused(error) || UNSENT_CODES.has(causeCode(error));

/** GET and HEAD change nothing on the server, so they can be sent again at will. */
const isReadRequest = (request: { readonly method: string }): boolean =>
  request.method === "GET" || request.method === "HEAD";

/**
 * POSTs that the server answers the same way when it gets them twice: reserving a build,
 * completing it and each upload that goes with it, registering and finalizing assets,
 * signing a patch upload, reading the credentials of a build, switching the organization.
 * Without these, one dropped connection would fail a long build or publish at its last step.
 */
const REPEATABLE_POST =
  /\/api\/(?:builds(?:\/[^/]+(?:\/(?:install-artifact|debug-artifacts|sparkle-deltas))?\/complete)?|updates\/[^/]+\/sourcemap\/complete|assets\/(?:upload|patch-upload|[^/]+\/finalize)|projects\/[^/]+\/build-credentials\/resolve|auth\/organization\/set-active)$/u;

/** Whether the server ends up the same when it gets this request twice. */
export const isRepeatable = (request: { readonly method: string; readonly url: string }): boolean =>
  isReadRequest(request) || (request.method === "POST" && REPEATABLE_POST.test(request.url));

/** A write that got no answer although it may have reached the server, which may have applied it. */
const isOutcomeUnknown = (error: HttpClientError.HttpClientError): boolean =>
  error.reason._tag === "TransportError" && !isReadRequest(error.request) && !isUnsent(error);

/**
 * Whether sending `error`'s request again is safe and may help. A write that is not
 * repeatable is sent again only when it provably never left, and a refused certificate
 * stays refused.
 */
export const canSendAgain = (error: HttpClientError.HttpClientError): boolean =>
  error.reason._tag === "TransportError" &&
  !isCertificateRefused(error) &&
  (isRepeatable(error.request) || isUnsent(error));

const describeCause = (cause: unknown): string | undefined => {
  if (!isRecord(cause) || typeof cause["message"] !== "string") {
    return undefined;
  }
  const message = cause["message"].replace(FETCH_ADVICE, "").replace(/\.$/u, "");
  const { code } = cause;
  return typeof code === "string" && !message.includes(code) ? `${code}: ${message}` : message;
};

const describedAs = (
  reason: HttpClientError.TransportError,
  description: string,
): HttpClientError.HttpClientError =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request: reason.request,
      cause: reason.cause,
      description,
    }),
  });

/**
 * The same error, whose message now says why no answer came (refused, unknown
 * host, certificate, dropped): the client itself says only "Transport error".
 */
export const explainTransportFailure = (
  error: HttpClientError.HttpClientError,
): HttpClientError.HttpClientError => {
  const { reason } = error;
  const description = reason._tag === "TransportError" ? describeCause(reason.cause) : undefined;
  return reason._tag !== "TransportError" ||
    reason.description !== undefined ||
    description === undefined
    ? error
    : describedAs(reason, description);
};

/** {@link explainTransportFailure}, with a warning when a write may have been applied. */
export const explainApiFailure = (
  error: HttpClientError.HttpClientError,
): HttpClientError.HttpClientError => {
  const explained = explainTransportFailure(error);
  const { reason } = explained;
  return reason._tag === "TransportError" && isOutcomeUnknown(error)
    ? describedAs(
        reason,
        `${reason.description ?? "no answer"}. The server may have applied this change already, so check before you run the command again`,
      )
    : explained;
};

/** So that a wait for a server that never answers is not a silent one. */
export const reportTimeout = (error: HttpClientError.HttpClientError): Effect.Effect<void> =>
  error.reason._tag === "TransportError" && Cause.isTimeoutError(error.reason.cause)
    ? Console.error(`No answer from the server within ${REQUEST_TIMEOUT}.`)
    : Effect.void;
