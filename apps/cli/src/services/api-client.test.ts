import { it } from "@effect/vitest";
import { Effect, Fiber, Layer, Ref } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock, TestConsole } from "effect/testing";

import type { HttpClientRequest } from "effect/http";

import { AuthRequiredError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { ApiClientLive, ApiClientService } from "./api-client";
import { AuthStore } from "./auth-store";
import { ConfigStore } from "./config-store";

import type { ApiClient } from "./api-client";

const notLoggedIn = new AuthRequiredError({ message: "Not logged in." });

/** A connection that fails with this code before any answer arrives, as Bun's fetch reports it. */
interface Dropped {
  readonly code: string;
  readonly message: string;
}
const reset: Dropped = { code: "ECONNRESET", message: "The socket connection was closed" };
const refused: Dropped = { code: "ECONNREFUSED", message: "Unable to connect" };

/** The live client over a scripted transport, with a settable token and base URL. */
const setup = (
  answer: (
    request: HttpClientRequest.HttpClientRequest,
    attempt: number,
  ) => Response | Dropped | "silence",
) => {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const token = Ref.makeUnsafe<string | undefined>("session-token");
  const baseUrl = Ref.makeUnsafe("https://api.example.com");
  const transport = HttpClient.make((request) =>
    Effect.suspend(() => {
      requests.push(request);
      const response = answer(request, requests.length);
      if (response === "silence") {
        return Effect.never;
      }
      return response instanceof Response
        ? Effect.succeed(HttpClientResponse.fromWeb(request, response))
        : Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: Object.assign(new TypeError(response.message), { code: response.code }),
              }),
            }),
          );
    }),
  );
  const layer = ApiClientLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, transport),
        Layer.succeed(AuthStore, {
          getStoredToken: Effect.fail(notLoggedIn),
          getToken: Effect.flatMap(Ref.get(token), (value) =>
            value === undefined ? Effect.fail(notLoggedIn) : Effect.succeed(value),
          ),
          saveToken: (value) => Ref.set(token, value),
          clearToken: Ref.set(token, undefined),
        }),
        Layer.succeed(ConfigStore, {
          getBaseUrl: Ref.get(baseUrl),
          getWebUrl: Effect.succeed("https://example.com"),
          getAssetCdnUrl: Effect.succeed("https://cdn.example.com"),
        }),
      ),
    ),
  );
  return { requests, token, baseUrl, layer };
};

const json = (status: number, body: unknown) => Response.json(body, { status });
const unauthorized = (message: string) => () => json(401, { _tag: "Unauthorized", message });

const createProject = Effect.gen(function* () {
  const { get } = yield* ApiClientService;
  const api = yield* get;
  return yield* api.projects.create({ payload: { name: "Example", slug: "example" } });
});

const readMe = Effect.gen(function* () {
  const { get } = yield* ApiClientService;
  const api = yield* get;
  return yield* api.me.get();
});

/** The writes a build or publish depends on, which the server answers again when repeated. */
const repeatableWrites: readonly (readonly [
  string,
  (api: ApiClient) => Effect.Effect<unknown, unknown>,
])[] = [
  [
    "completing a build",
    (api) =>
      api.builds.complete({
        params: { id: "build-1" },
        payload: { sha256: "a".repeat(64), byteSize: 1 },
      }),
  ],
  [
    "registering assets",
    (api) => api.assets.upload({ payload: { projectId: "project-1", assets: [] } }),
  ],
  [
    "completing an install artifact",
    (api) =>
      api.builds.completeInstallArtifact({
        params: { id: "build-1" },
        payload: { sha256: "a".repeat(64), byteSize: 1 },
      }),
  ],
  [
    "completing a debug artifact",
    (api) =>
      api.builds.completeDebugArtifact({
        params: { id: "build-1" },
        payload: { type: "dsym", sha256: "a".repeat(64), byteSize: 1 },
      }),
  ],
  [
    "completing a Sparkle delta",
    (api) =>
      api.desktopReleases.completeSparkleDelta({
        params: { id: "build-1" },
        payload: { deltaFrom: "1", sha256: "a".repeat(64), byteSize: 1 },
      }),
  ],
  [
    "completing a sourcemap",
    (api) =>
      api.updates.completeSourcemap({
        params: { id: "update-1" },
        payload: { sha256: "a".repeat(64), byteSize: 1 },
      }),
  ],
  ["finalizing an asset", (api) => api.assets.finalize({ params: { hash: "example" } })],
  [
    "signing a patch upload",
    (api) =>
      api.assets.patchUpload({
        payload: {
          projectId: "project-1",
          runtimeVersion: "1.0.0",
          platform: "ios",
          fromUpdateId: "update-1",
          toUpdateId: "update-2",
        },
      }),
  ],
  [
    "resolving build credentials",
    (api) =>
      api.buildCredentials.resolve({
        params: { projectId: "project-1" },
        payload: { platform: "android", applicationIdentifier: "com.example.app" },
      }),
  ],
];

describe("management API retries", () => {
  // The create may have been committed before the response failed.
  it.live.each([500, 503, 429])("sends a POST once when the answer is %i", (status) => {
    const { requests, layer } = setup(() => new Response(null, { status }));
    return Effect.gen(function* () {
      yield* Effect.flip(createProject);
      expect(requests.map((request) => request.method)).toStrictEqual(["POST"]);
    }).pipe(Effect.provide(layer));
  });

  it.live(
    "sends a write once when the connection drops, and says that it may have been applied",
    () => {
      const { requests, layer } = setup(() => reset);
      return Effect.gen(function* () {
        const error: unknown = yield* Effect.flip(createProject);
        expect(requests).toHaveLength(1);
        expect(formatCause(error)).toContain("ECONNRESET: The socket connection was closed");
        expect(formatCause(error)).toContain("The server may have applied this change already");
      }).pipe(Effect.provide(layer));
    },
  );

  it.live.each([
    ["a write whose connection was refused", refused, createProject],
    ["a write whose host was not found", { ...refused, code: "ENOTFOUND" }, createProject],
    ["a read whose connection dropped", reset, readMe],
  ] as const)("tries again: %s", ([, failure, sent]) => {
    const call: Effect.Effect<unknown, unknown, ApiClientService> = sent;
    const { requests, layer } = setup((_request, attempt) =>
      attempt === 1 ? failure : json(403, { _tag: "Forbidden", message: "no" }),
    );
    return Effect.gen(function* () {
      expect(yield* Effect.flip(call)).toMatchObject({ _tag: "Forbidden" });
      expect(requests).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });

  // One of these comes last in a long build, and the server expects it twice.
  it.live.each(repeatableWrites)("tries again when the connection drops while %s", ([, send]) => {
    const { requests, layer } = setup((_request, attempt) =>
      attempt === 1 ? reset : json(403, { _tag: "Forbidden", message: "no" }),
    );
    return Effect.gen(function* () {
      const api = yield* (yield* ApiClientService).get;
      expect(yield* Effect.flip(send(api))).toMatchObject({ _tag: "Forbidden" });
      expect(requests).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });

  it.live("does not repeat a request whose certificate is refused", () => {
    const { requests, layer } = setup(() => ({
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
      message: "self signed certificate",
    }));
    return Effect.gen(function* () {
      const error: unknown = yield* Effect.flip(readMe);
      expect(requests).toHaveLength(1);
      expect(formatCause(error)).toContain("DEPTH_ZERO_SELF_SIGNED_CERT: self signed certificate");
    }).pipe(Effect.provide(layer));
  });
});

describe("a server that never answers", () => {
  it.effect("gives up on a write after a minute without sending it again", () => {
    const { requests, layer } = setup(() => "silence");
    return Effect.gen(function* () {
      const call = yield* Effect.forkChild(Effect.flip(createProject));
      yield* TestClock.adjust("60 seconds");
      const error: unknown = yield* Fiber.join(call);
      expect(requests).toHaveLength(1);
      expect(formatCause(error)).toContain("timed out after 1m");
      expect(formatCause(error)).toContain("The server may have applied this change already");
      expect(yield* TestConsole.errorLines).toStrictEqual([
        "No answer from the server within 60 seconds.",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("tries a read again", () => {
    const { requests, layer } = setup((_request, attempt) =>
      attempt === 1 ? "silence" : json(403, { _tag: "Forbidden", message: "no" }),
    );
    return Effect.gen(function* () {
      const call = yield* Effect.forkChild(Effect.flip(readMe));
      yield* TestClock.adjust("61 seconds");
      expect(yield* Fiber.join(call)).toMatchObject({ _tag: "Forbidden" });
      expect(requests).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });
});

describe("an answer whose body does not arrive", () => {
  /** The headers and the first bytes, and then nothing, or the end of the connection. */
  const cutBody = (status: number, end?: Error) =>
    new Response(
      new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode("{"));
        },
        pull: (controller) => {
          if (end !== undefined) {
            controller.error(end);
          }
        },
      }),
      { status },
    );
  const dropped = Object.assign(new Error(reset.message), { code: reset.code });

  it.live("says that a write may have been applied, and sends it once", () => {
    const { requests, layer } = setup(() => cutBody(201, dropped));
    return Effect.gen(function* () {
      const error: unknown = yield* Effect.flip(createProject);
      expect(requests).toHaveLength(1);
      expect(formatCause(error)).toContain("ECONNRESET: The socket connection was closed");
      expect(formatCause(error)).toContain("The server may have applied this change already");
    }).pipe(Effect.provide(layer));
  });

  it.live("tries a read again", () => {
    const { requests, layer } = setup((_request, attempt) =>
      attempt === 1 ? cutBody(200, dropped) : json(403, { _tag: "Forbidden", message: "no" }),
    );
    return Effect.gen(function* () {
      expect(yield* Effect.flip(readMe)).toMatchObject({ _tag: "Forbidden" });
      expect(requests).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("gives up on a body that stalls after a minute", () => {
    const { requests, layer } = setup(() => cutBody(201));
    return Effect.gen(function* () {
      const call = yield* Effect.forkChild(Effect.flip(createProject));
      yield* TestClock.adjust("60 seconds");
      const error: unknown = yield* Fiber.join(call);
      expect(requests).toHaveLength(1);
      expect(formatCause(error)).toContain("timed out after 1m");
      expect(formatCause(error)).toContain("The server may have applied this change already");
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([404, 502])("still names the status of an error: %i", (status) => {
    const { requests, layer } = setup(() => cutBody(status));
    return Effect.gen(function* () {
      const call = yield* Effect.forkChild(Effect.flip(createProject));
      yield* TestClock.adjust("5 seconds");
      expect(formatCause(yield* Fiber.join(call))).toContain(String(status));
      expect(requests).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  });
});

describe("an answer the API does not declare", () => {
  it.effect("is named by its status, the server's message and the wait it asks for", () => {
    const { layer } = setup(() =>
      Response.json(
        { message: "Too many requests" },
        { status: 429, headers: { "retry-after": "7" } },
      ),
    );
    return Effect.gen(function* () {
      expect(yield* Effect.flip(readMe)).toMatchObject({
        _tag: "ServerError",
        status: 429,
        message:
          "The server answered 429: Too many requests (GET https://api.example.com/api/me). Try again in 7 second(s).",
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("needs no readable body", () => {
    const { layer } = setup(() => new Response("<h1>Bad gateway</h1>", { status: 502 }));
    return Effect.gen(function* () {
      expect(yield* Effect.flip(readMe)).toMatchObject({
        _tag: "ServerError",
        message: "The server answered 502 (GET https://api.example.com/api/me).",
      });
    }).pipe(Effect.provide(layer));
  });
});

describe("a refused credential", () => {
  it.effect("turns a 401 into AuthRequiredError with the login command", () => {
    const { layer } = setup(unauthorized("Invalid session"));
    return Effect.gen(function* () {
      const error: unknown = yield* Effect.flip(createProject);
      expect(error).toBeInstanceOf(AuthRequiredError);
      expect(error).toMatchObject({
        message: "Your login is no longer valid (Invalid session). Run `better-update login`.",
      });
      expect(error).not.toHaveProperty("robotToken");
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps the server's own instruction as it is", () => {
    const message = "This login is no longer accepted. Run `better-update login`.";
    const { layer } = setup(unauthorized(message));
    return Effect.gen(function* () {
      expect(yield* Effect.flip(createProject)).toMatchObject({ message });
    }).pipe(Effect.provide(layer));
  });

  it.effect("marks a refused robot token, which no login can replace", () => {
    const { token, layer } = setup(unauthorized("Invalid robot bearer secret"));
    return Effect.gen(function* () {
      yield* Ref.set(token, "bu_robot_example");
      const error: unknown = yield* Effect.flip(createProject);
      expect(error).toMatchObject({ _tag: "AuthRequiredError", robotToken: true });
      expect(error).toHaveProperty("message", expect.stringContaining("BETTER_UPDATE_ROBOT"));
    }).pipe(Effect.provide(layer));
  });

  it.effect("leaves every other API error alone", () => {
    const { layer } = setup(() =>
      json(403, { _tag: "Forbidden", message: "No active organization selected" }),
    );
    return Effect.gen(function* () {
      expect(yield* Effect.flip(createProject)).toMatchObject({
        _tag: "Forbidden",
        message: "No active organization selected",
      });
    }).pipe(Effect.provide(layer));
  });
});

describe("client reuse", () => {
  it.effect("builds one client per token and base URL", () => {
    const { requests, token, baseUrl, layer } = setup(unauthorized("Invalid session"));
    return Effect.gen(function* () {
      const { get } = yield* ApiClientService;
      const first = yield* get;
      expect(yield* get).toBe(first);

      yield* Ref.set(token, "token-after-login");
      const second = yield* get;
      expect(second).not.toBe(first);

      yield* Ref.set(baseUrl, "https://other.example.com");
      const third = yield* get;
      expect(third).not.toBe(second);
      yield* Effect.flip(third.me.get());
      expect(requests[0]?.headers["authorization"]).toBe("Bearer token-after-login");
      expect(requests[0]?.url).toContain("https://other.example.com/");

      yield* Ref.set(token, undefined);
      expect(yield* Effect.flip(get)).toBe(notLoggedIn);
    }).pipe(Effect.provide(layer));
  });
});
