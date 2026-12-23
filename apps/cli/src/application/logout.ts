import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { printHuman } from "../lib/output";
import { AuthStore } from "../services/auth-store";
import { ConfigStore } from "../services/config-store";

/** Long enough for a slow link, short enough that logging out offline is no wait. */
const SIGN_OUT_TIMEOUT = "5 seconds";

/**
 * Ends the stored login on the server, so that a copy of the token stops
 * working too. Not the robot in BETTER_UPDATE_ROBOT, which has no session and
 * would hide the login being removed. False when that login may live on.
 */
const endServerSession = Effect.gen(function* () {
  const authStore = yield* AuthStore;
  const token = yield* authStore.getStoredToken.pipe(Effect.orElseSucceed(() => undefined));
  if (token === undefined) {
    return true;
  }
  const client = yield* HttpClient.HttpClient;
  const configStore = yield* ConfigStore;
  const baseUrl = yield* configStore.getBaseUrl;
  const request = HttpClientRequest.post(`${baseUrl}/api/auth/sign-out`).pipe(
    HttpClientRequest.bearerToken(token),
  );
  return yield* client.execute(request).pipe(
    Effect.map((response) => response.status >= 200 && response.status < 300),
    Effect.timeout(SIGN_OUT_TIMEOUT),
    Effect.orElseSucceed(() => false),
  );
});

/**
 * Always removes the token from this machine, also when the server is out of
 * reach. The result says whether no login of it is left on the server either.
 */
export const runLogout = Effect.gen(function* () {
  const ended = yield* endServerSession;
  const authStore = yield* AuthStore;
  yield* authStore.clearToken;
  yield* printHuman("Logged out. Auth token removed.");
  if (!ended) {
    yield* printHuman(
      "Could not end the login on the server. A copy of the token works until it expires.",
    );
  }
  return ended;
});
