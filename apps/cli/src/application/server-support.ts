import { isRecord } from "@better-update/type-guards";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { formatCause } from "../lib/format-error";
import { withRequestTimeout } from "../lib/transport-failure";
import { ConfigStore } from "../services/config-store";

/** What `/api/config` reports a server can do; an older server leaves it out. */
type ServerFeature = "signedUpdateIds" | "republishRollout";

/**
 * Fail unless the server reports `feature`. An older server drops request
 * fields it does not know and still answers success, so this has to be asked
 * before a request whose meaning depends on one.
 */
export const requireServerFeature = <Err>(params: {
  readonly feature: ServerFeature;
  /** What would go wrong on a server without it. */
  readonly refusal: string;
  readonly makeError: (message: string) => Err;
}): Effect.Effect<void, Err, ConfigStore | HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const configStore = yield* ConfigStore;
    const baseUrl = yield* configStore.getBaseUrl;
    const client = withRequestTimeout(yield* HttpClient.HttpClient);
    const config = yield* client.get(`${baseUrl}/api/config`).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.mapError((cause) =>
        params.makeError(
          `Could not check what the server at ${baseUrl} supports: ${formatCause(cause)}`,
        ),
      ),
    );
    if (!isRecord(config) || config[params.feature] !== true) {
      return yield* Effect.fail(
        params.makeError(`${params.refusal} Upgrade the server, then run this command again.`),
      );
    }
    return undefined;
  });
