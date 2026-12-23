import { ManagementApi } from "@better-update/api";
import { Context, Effect, Layer, Option, Predicate, Ref, Schedule, Schema } from "effect";
import { FetchHttpClient, Headers, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { AuthRequiredError, LoginError, OrgError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { nameServerAnswer } from "../lib/server-error";
import {
  canSendAgain,
  explainApiFailure,
  isRepeatable,
  reportTimeout,
  withRequestTimeout,
} from "../lib/transport-failure";
import { AuthStore } from "./auth-store";
import { ConfigStore } from "./config-store";

const client = HttpApiClient.make(ManagementApi);
export type ApiClient = Effect.Success<typeof client>;

// Better Auth's organization endpoints live on the auth routes (`/api/auth/*`),
// outside the typed ManagementApi — the CLI calls them raw, authenticated with
// the same bearer session token the typed client sends. Only the fields the CLI
// renders are decoded; extra fields are ignored.
const AuthOrganizationSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
});
const AuthOrganizationList = Schema.Array(AuthOrganizationSchema);

/** An organization the authenticated user belongs to (from `organization/list`). */
export type AuthOrganization = typeof AuthOrganizationSchema.Type;

export class ApiClientService extends Context.Service<
  ApiClientService,
  {
    readonly get: Effect.Effect<ApiClient, AuthRequiredError>;
    readonly exchangeOneTimeToken: (oneTimeToken: string) => Effect.Effect<string, LoginError>;
    /** The organizations the authenticated user is a member of. */
    readonly listOrganizations: Effect.Effect<
      readonly AuthOrganization[],
      AuthRequiredError | OrgError
    >;
    /**
     * Point this CLI session at another organization (better-auth
     * `organization/set-active`). Every later request scopes to it.
     */
    readonly setActiveOrganization: (
      organizationId: string,
    ) => Effect.Effect<void, AuthRequiredError | OrgError>;
  }
>()("cli/ApiClient") {}

export const apiClient: Effect.Effect<ApiClient, AuthRequiredError, ApiClientService> =
  // eslint-disable-next-line unicorn/no-array-method-this-argument -- Effect.flatMap, not Array.prototype.flatMap; the second arg is a continuation, not a thisArg
  Effect.flatMap(ApiClientService, ({ get }) => get);

/** Minted by the server for `credentials robot create` (auth/constants.ts there). */
const ROBOT_TOKEN_PREFIX = "bu_robot_";
const isRobotToken = (token: string) => token.startsWith(ROBOT_TOKEN_PREFIX);
const LOGIN_COMMAND = "better-update login";

/**
 * The server answered 401 to `token`: exit 3, and a login prompt when prompts
 * are allowed. Signing in replaces a session but never a robot token, so that
 * one is marked to skip the prompt.
 */
const tokenRefused = (token: string, reason: string): AuthRequiredError => {
  if (isRobotToken(token)) {
    return new AuthRequiredError({
      message: `The server refused the robot token (${reason}). Check BETTER_UPDATE_ROBOT, or create a new robot with \`better-update credentials robot create\`.`,
      robotToken: true,
    });
  }
  return new AuthRequiredError({
    message: reason.includes(LOGIN_COMMAND)
      ? reason
      : `Your login is no longer valid (${reason}). Run \`${LOGIN_COMMAND}\`.`,
  });
};

const isUnauthorized = (error: unknown): error is { readonly message: string } =>
  Predicate.isTagged(error, "Unauthorized") &&
  "message" in error &&
  typeof error.message === "string";

/** One kept open through a long build may be dead by now, and a write gets no second try. */
const onFreshConnection = Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false });

/**
 * Bounds each attempt, and repeats one that a flaky network broke (DNS hiccup,
 * dropped connection, timeout) so that it does not sink a multi-minute build.
 * A write whose answer was lost is not repeated, since the server may have
 * applied it, unless a second one changes nothing. Neither is an error response.
 */
const withRequestPolicy = (httpClient: HttpClient.HttpClient): HttpClient.HttpClient =>
  httpClient.pipe(
    withRequestTimeout,
    HttpClient.transform((attempt, request) =>
      (isRepeatable(request) ? attempt : onFreshConnection(attempt)).pipe(
        Effect.tapError(reportTimeout),
        Effect.retry({
          while: canSendAgain,
          times: 4,
          schedule: Schedule.exponential("500 millis", 2),
        }),
        Effect.mapError(explainApiFailure),
      ),
    ),
  );

export const ApiClientLive = Layer.effect(
  ApiClientService,
  Effect.gen(function* () {
    const httpClient = withRequestPolicy(yield* HttpClient.HttpClient);
    const authStore = yield* AuthStore;
    const configStore = yield* ConfigStore;

    // Building the client walks every endpoint, and a publish asks for it once
    // per asset. Keyed by what it was built from, so a login takes effect.
    const lastBuilt = yield* Ref.make<
      { readonly token: string; readonly baseUrl: string; readonly api: ApiClient } | undefined
    >(undefined);

    return {
      get: Effect.gen(function* () {
        const token = yield* authStore.getToken;
        const baseUrl = yield* configStore.getBaseUrl;
        const last = yield* Ref.get(lastBuilt);
        if (last?.token === token && last.baseUrl === baseUrl) {
          return last.api;
        }
        const api = yield* HttpApiClient.make(ManagementApi, {
          transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
          // The endpoint types keep saying `Unauthorized`; the tag never arrives.
          transformResponse: Effect.catch((error) =>
            isUnauthorized(error)
              ? Effect.fail(tokenRefused(token, error.message))
              : Effect.flatMap(nameServerAnswer(error), Effect.fail),
          ),
          baseUrl,
        }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
        yield* Ref.set(lastBuilt, { token, baseUrl, api });
        return api;
      }),

      // The browser hands the CLI a Better Auth one-time token; exchange it at
      // the verify endpoint for a real session token, surfaced via the
      // `set-auth-token` response header by the `bearer` plugin. That token is
      // what every later request sends as `Authorization: Bearer`.
      exchangeOneTimeToken: (oneTimeToken: string) =>
        Effect.gen(function* () {
          const baseUrl = yield* configStore.getBaseUrl;
          const request = yield* HttpClientRequest.post(
            `${baseUrl}/api/auth/one-time-token/verify`,
          ).pipe(
            HttpClientRequest.bodyJson({ token: oneTimeToken }),
            Effect.mapError(
              () => new LoginError({ message: "Could not encode the login request." }),
            ),
          );
          const response = yield* httpClient.execute(request).pipe(
            Effect.mapError(
              (cause) =>
                new LoginError({
                  message: `Could not reach the login server: ${formatCause(cause)}`,
                }),
            ),
          );
          if (response.status < 200 || response.status >= 300) {
            return yield* new LoginError({
              message: `Login token exchange failed (HTTP ${response.status}). Run \`better-update login\` again.`,
            });
          }
          const sessionToken = Headers.get(response.headers, "set-auth-token");
          if (Option.isNone(sessionToken)) {
            return yield* new LoginError({
              message:
                "The login server did not return a session token (missing set-auth-token header).",
            });
          }
          return sessionToken.value;
        }),

      listOrganizations: Effect.gen(function* () {
        const token = yield* authStore.getToken;
        const baseUrl = yield* configStore.getBaseUrl;
        const request = HttpClientRequest.get(`${baseUrl}/api/auth/organization/list`).pipe(
          HttpClientRequest.bearerToken(token),
        );
        const response = yield* httpClient
          .execute(request)
          .pipe(
            Effect.mapError(
              (cause) =>
                new OrgError({ message: `Could not reach the server: ${formatCause(cause)}` }),
            ),
          );
        if (response.status === 401) {
          return yield* tokenRefused(token, "Invalid session");
        }
        if (response.status < 200 || response.status >= 300) {
          return yield* new OrgError({
            message: `Listing organizations failed (HTTP ${response.status}).`,
          });
        }
        const body = yield* response.json.pipe(
          Effect.mapError(
            () => new OrgError({ message: "The organization list response was not valid JSON." }),
          ),
        );
        return yield* Schema.decodeUnknownEffect(AuthOrganizationList)(body).pipe(
          Effect.mapError(
            () => new OrgError({ message: "Unexpected organization list response shape." }),
          ),
        );
      }),

      setActiveOrganization: (organizationId: string) =>
        Effect.gen(function* () {
          const token = yield* authStore.getToken;
          const baseUrl = yield* configStore.getBaseUrl;
          const request = yield* HttpClientRequest.post(
            `${baseUrl}/api/auth/organization/set-active`,
          ).pipe(
            HttpClientRequest.bearerToken(token),
            HttpClientRequest.bodyJson({ organizationId }),
            Effect.mapError(
              () => new OrgError({ message: "Could not encode the switch request." }),
            ),
          );
          const response = yield* httpClient
            .execute(request)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrgError({ message: `Could not reach the server: ${formatCause(cause)}` }),
              ),
            );
          if (response.status === 401) {
            return yield* tokenRefused(token, "Invalid session");
          }
          if (response.status < 200 || response.status >= 300) {
            return yield* new OrgError({
              message: `Switching the active organization failed (HTTP ${response.status}).`,
            });
          }
        }),
    };
  }),
);
