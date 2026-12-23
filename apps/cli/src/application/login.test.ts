import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestConsole, TestTerminal } from "effect/testing";

import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { makeOutputModeLayer } from "../lib/output-mode";
import { ApiClientService } from "../services/api-client";
import { AuthStore } from "../services/auth-store";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { runLogin } from "./login";

/** Pastes `token` into `login --api-key` against a server that answers `status` with `body`. */
const pasteToken = (token: string, status: number, body: unknown = {}) => {
  const saved: string[] = [];
  const requests: string[] = [];
  const services = Layer.mergeAll(
    NodeServices.layer,
    TestTerminal.layer(),
    makeInteractiveModeLayer(true),
    makeOutputModeLayer(false),
    Layer.succeed(AuthStore, {
      saveToken: (value: string) =>
        Effect.sync(() => {
          saved.push(value);
        }),
    } as unknown as typeof AuthStore.Service),
    Layer.succeed(ConfigStore, {
      getBaseUrl: Effect.succeed("https://api.example.com"),
    } as unknown as typeof ConfigStore.Service),
    Layer.succeed(CliRuntime, {} as unknown as typeof CliRuntime.Service),
    Layer.succeed(ApiClientService, {} as unknown as typeof ApiClientService.Service),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          requests.push(`${request.url} ${String(request.headers["authorization"])}`);
          return HttpClientResponse.fromWeb(request, Response.json(body, { status }));
        }),
      ),
    ),
  );
  return Effect.gen(function* () {
    yield* TestTerminal.inputText(`${token}\n`);
    const result = yield* Effect.result(runLogin({ manualApiKey: true }));
    return { result, saved, requests };
  }).pipe(Effect.provide(services));
};

describe(runLogin, () => {
  it.effect("saves a pasted token that the management API accepts", () =>
    Effect.gen(function* () {
      const { result, saved, requests } = yield* pasteToken(" cli_token ", 200);
      expect(result._tag).toBe("Success");
      expect(requests).toStrictEqual(["https://api.example.com/api/me Bearer cli_token"]);
      expect(saved).toStrictEqual(["cli_token"]);
      expect((yield* TestConsole.logLines).join("\n")).toContain("Logged in successfully");
    }),
  );

  it.effect.each([
    [401, "browser session token does not work"],
    [403, "HTTP 403"],
    [
      403,
      "accepted this token but refused access: No active organization selected. It was not saved.",
      { _tag: "Forbidden", message: "No active organization selected" },
    ],
    [503, "HTTP 503"],
  ] as const)("does not save a pasted token on HTTP %s: %s", ([status, message, body]) =>
    Effect.gen(function* () {
      const { result, saved } = yield* pasteToken("other_token", status, body);
      expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "LoginError" } });
      expect(String(result._tag === "Failure" ? result.failure : "")).toContain(message);
      expect(saved).toStrictEqual([]);
    }),
  );
});
