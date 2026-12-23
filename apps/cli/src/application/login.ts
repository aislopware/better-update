import { isRecord } from "@better-update/type-guards";
import { Console, Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { createBrowserLoginServer } from "../lib/browser-login";
import { LoginError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { openUrl } from "../lib/open-url";
import { printHuman } from "../lib/output";
import { promptPassword, requireInteractive } from "../lib/prompts";
import { withRequestTimeout } from "../lib/transport-failure";
import { ApiClientService } from "../services/api-client";
import { AuthStore } from "../services/auth-store";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";

const browserLogin = Effect.scoped(
  Effect.gen(function* () {
    // The browser round-trip needs a human at the keyboard; in CI/--json it
    // would open a browser nobody sees and wait forever for the callback.
    yield* requireInteractive(
      "Browser login",
      "Authenticate with BETTER_UPDATE_ROBOT (CI) or run `login --api-key` interactively.",
    );
    const configStore = yield* ConfigStore;
    const authStore = yield* AuthStore;
    const webUrl = yield* configStore.getWebUrl;

    const loginServer = yield* Effect.acquireRelease(
      Effect.promise(async () => createBrowserLoginServer()),
      (server) => Effect.sync(server.stop),
    );

    const loginUrl = `${webUrl}/auth/cli-login?callbackUrl=${encodeURIComponent(loginServer.callbackUrl)}`;

    yield* Console.log("Opening browser for better-update login...");
    yield* Console.log(`If it does not open, visit:\n${loginUrl}`);
    yield* Console.log("");
    const runtime = yield* CliRuntime;
    yield* openUrl(loginUrl, runtime.platform);

    const oneTimeToken = yield* loginServer.waitForToken;
    const apiClientService = yield* ApiClientService;
    const sessionToken = yield* apiClientService.exchangeOneTimeToken(oneTimeToken);
    yield* authStore.saveToken(sessionToken);
    yield* Console.log("");
    yield* Console.log("Logged in successfully. Token saved to ~/.better-update/auth.json");
  }),
);

/** Fails unless the management API accepts `token`, so a useless one is never saved. */
const checkPastedToken = (token: string) =>
  Effect.gen(function* () {
    const client = withRequestTimeout(yield* HttpClient.HttpClient);
    const configStore = yield* ConfigStore;
    const baseUrl = yield* configStore.getBaseUrl;
    const response = yield* client
      .execute(
        HttpClientRequest.get(`${baseUrl}/api/me`).pipe(HttpClientRequest.bearerToken(token)),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new LoginError({
              message: `Could not check the token with the server: ${formatCause(cause)}`,
            }),
        ),
      );
    if (response.status === 401) {
      return yield* new LoginError({
        message:
          "The server refused this token, so it was not saved. Paste the token from another CLI login (`~/.better-update/auth.json` there); a browser session token does not work. In CI, use a robot token (BETTER_UPDATE_ROBOT).",
      });
    }
    if (response.status === 403) {
      const body = yield* response.json.pipe(Effect.orElseSucceed(() => undefined));
      const reason = isRecord(body) ? body["message"] : undefined;
      if (typeof reason === "string" && reason.length > 0) {
        return yield* new LoginError({
          message: `The server accepted this token but refused access: ${reason}. It was not saved.`,
        });
      }
    }
    if (response.status < 200 || response.status >= 300) {
      return yield* new LoginError({
        message: `Could not check the token (HTTP ${String(response.status)}), so it was not saved.`,
      });
    }
    return undefined;
  });

const manualLogin = Effect.gen(function* () {
  yield* requireInteractive("Session token prompt");
  yield* printHuman(
    "Log in to better-update by pasting the session token of another CLI login (~/.better-update/auth.json there)",
  );
  yield* printHuman("");

  const token = (yield* promptPassword("Paste your session token:")).trim();
  yield* checkPastedToken(token);
  const authStore = yield* AuthStore;
  yield* authStore.saveToken(token);
  yield* Console.log("");
  yield* Console.log("Logged in successfully. Token saved to ~/.better-update/auth.json");
});

export const runLogin = (options: { readonly manualApiKey: boolean }) =>
  Effect.gen(function* () {
    if (options.manualApiKey) {
      yield* manualLogin;
      return;
    }

    yield* browserLogin;
  });
