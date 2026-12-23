import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";

import { createAuth } from "../auth";
import { cloudflareEnv } from "../cloudflare/context";
import { Forbidden } from "../errors";
import { CurrentActor } from "./current-actor";
import { isSessionRefusal, toStandardHeaders } from "./middleware";

/**
 * Gate for what outlasts the session it was made with: a robot key, an
 * invitation, a role given to someone, an unlocked vault. A browser is let in by
 * its signed cookie cache, which can outlive a revocation by minutes, so its
 * session is read again here.
 * CLI logins and robots carry no such cache and pass.
 */
export const assertLiveSession = Effect.gen(function* () {
  const ctx = yield* CurrentActor;
  if (ctx.transport !== "cookie") {
    return;
  }
  const env = yield* cloudflareEnv;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const live = yield* Effect.tryPromise({
    try: async () =>
      createAuth(env).api.getSession({
        headers: toStandardHeaders(request.headers),
        query: { disableCookieCache: true, disableRefresh: true },
      }),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((error) =>
      isSessionRefusal(error)
        ? Effect.fail(new Forbidden({ message: "Session verification failed" }))
        : Effect.die(error),
    ),
  );
  if (live?.session.id !== ctx.sessionId) {
    return yield* new Forbidden({ message: "Your session has ended. Sign in again." });
  }
});
