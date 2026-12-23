import { safeJsonParse } from "@better-update/safe-json";
import { isRecord } from "@better-update/type-guards";
import { Effect } from "effect";
import { HttpClientError } from "effect/http";

import { ServerError } from "./exit-codes";

const retryHint = (retryAfter: string | undefined): string => {
  if (retryAfter === undefined || retryAfter === "") {
    return "";
  }
  return /^\d+$/u.test(retryAfter)
    ? ` Try again in ${retryAfter} second(s).`
    : ` Try again after ${retryAfter}.`;
};

/**
 * Name an answer the API does not declare (a 429 or a 5xx, often from a proxy)
 * by its status and by the `message` of its body: the client reports it as a
 * decoding problem. Any other error comes back as it is.
 */
export const nameServerAnswer = (error: unknown): Effect.Effect<unknown> =>
  Effect.gen(function* () {
    if (!HttpClientError.isHttpClientError(error) || error.reason._tag !== "DecodeError") {
      return error;
    }
    const { response, methodAndUrl } = error.reason;
    if (response.status >= 200 && response.status < 300) {
      return error;
    }
    const body = yield* response.text.pipe(
      Effect.map(safeJsonParse),
      Effect.orElseSucceed(() => undefined),
    );
    const reason =
      isRecord(body) && typeof body["message"] === "string" && body["message"] !== ""
        ? `: ${body["message"].replace(/\.$/u, "")}`
        : "";
    return new ServerError({
      message: `The server answered ${response.status}${reason} (${methodAndUrl}).${retryHint(response.headers["retry-after"])}`,
      status: response.status,
    });
  });
