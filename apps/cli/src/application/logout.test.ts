import { it } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock, TestConsole } from "effect/testing";

import type { HttpClientError } from "effect/http";

import { makeOutputModeLayer } from "../lib/output-mode";
import { serializeRobotEnv } from "../lib/robot-env";
import { AuthStoreLive } from "../services/auth-store";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { runLogout } from "./logout";

const NOT_ENDED =
  "Could not end the login on the server. A copy of the token works until it expires.";

const AUTH_FILE = "/home/example/.better-update/auth.json";

/** Logs out with `token` stored, against a server that gives `answer`. */
const setup = (
  token: string | undefined,
  answer: Effect.Effect<Response, HttpClientError.HttpClientError>,
  robotEnv?: string,
) => {
  const events: string[] = [];
  const machine = Layer.mergeAll(
    FileSystem.layerNoop({
      ...(token === undefined
        ? {}
        : { readFileString: () => Effect.succeed(JSON.stringify({ token })) }),
      remove: (path) =>
        Effect.sync(() => {
          events.push(`remove ${path}`);
        }),
    }),
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: "linux",
      cwd: Effect.succeed("/"),
      getEnv: (name) => Effect.succeed(name === "BETTER_UPDATE_ROBOT" ? robotEnv : undefined),
      homeDirectory: Effect.succeed("/home/example"),
      userName: Effect.succeed("example"),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: () => Effect.void,
    }),
  );
  const layer = Layer.mergeAll(
    makeOutputModeLayer(false),
    AuthStoreLive.pipe(Layer.provide(machine)),
    Layer.succeed(ConfigStore, {
      getBaseUrl: Effect.succeed("https://api.example.com"),
      getWebUrl: Effect.succeed("https://example.com"),
      getAssetCdnUrl: Effect.succeed("https://cdn.example.com"),
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.suspend(() => {
          events.push(
            `${request.method} ${request.url} ${String(request.headers["authorization"])}`,
          );
          return answer.pipe(
            Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
          );
        }),
      ),
    ),
  );
  return { events, layer };
};

const SIGN_OUT = "POST https://api.example.com/api/auth/sign-out Bearer cli_token";
const REMOVED = `remove ${AUTH_FILE}`;

describe("logout", () => {
  it.effect("ends the login on the server, then removes the token", () => {
    const { events, layer } = setup(
      "cli_token",
      Effect.sync(() => Response.json({ success: true })),
    );
    return Effect.gen(function* () {
      expect(yield* runLogout).toBe(true);
      expect(events).toStrictEqual([SIGN_OUT, REMOVED]);
      expect(yield* TestConsole.logLines).toStrictEqual(["Logged out. Auth token removed."]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("still removes the token, and says so, when the server refuses", () => {
    const { events, layer } = setup(
      "cli_token",
      Effect.sync(() => new Response(null, { status: 503 })),
    );
    return Effect.gen(function* () {
      expect(yield* runLogout).toBe(false);
      expect(events).toStrictEqual([SIGN_OUT, REMOVED]);
      expect(yield* TestConsole.logLines).toContain(NOT_ENDED);
    }).pipe(Effect.provide(layer));
  });

  it.effect("does not wait for a server that never answers", () => {
    const { events, layer } = setup("cli_token", Effect.never);
    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(runLogout);
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(fiber)).toBe(false);
      expect(events).toStrictEqual([SIGN_OUT, REMOVED]);
      expect(yield* TestConsole.logLines).toContain(NOT_ENDED);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["a robot token", serializeRobotEnv({ bearer: "bu_robot_example", identity: null })],
    ["a malformed value", "not-a-robot"],
  ])("ends the stored login also with %s in BETTER_UPDATE_ROBOT", ([, robotEnv]) => {
    const { events, layer } = setup(
      "cli_token",
      Effect.sync(() => Response.json({ success: true })),
      robotEnv,
    );
    return Effect.gen(function* () {
      yield* runLogout;
      expect(events).toStrictEqual([SIGN_OUT, REMOVED]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks nothing of the server when there is no login to end", () => {
    const { events, layer } = setup(undefined, Effect.die("no request expected"));
    return Effect.gen(function* () {
      expect(yield* runLogout).toBe(true);
      expect(events).toStrictEqual([REMOVED]);
    }).pipe(Effect.provide(layer));
  });
});
