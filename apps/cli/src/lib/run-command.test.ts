import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestConsole } from "effect/testing";

import { ApiClientService } from "../services/api-client";
import { AuthStore } from "../services/auth-store";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { AuthRequiredError } from "./exit-codes";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { makeOutputModeLayer } from "./output-mode";
import { retryOnceAfterLogin, runCommand } from "./run-command";

const attempt = (failure: AuthRequiredError) => {
  const events: string[] = [];
  const command = Effect.suspend(() => {
    events.push("run");
    return events.length === 1 ? Effect.fail(failure) : Effect.succeed("done");
  });
  const login = Effect.sync(() => {
    events.push("login");
  });
  return { events, run: retryOnceAfterLogin(command, login) };
};

const refusedSession = new AuthRequiredError({ message: "Your login is no longer valid." });
const refusedRobot = new AuthRequiredError({ message: "Robot refused.", robotToken: true });

describe(retryOnceAfterLogin, () => {
  it.effect("logs in and runs the command again when a session is refused", () => {
    const { events, run } = attempt(refusedSession);
    return Effect.gen(function* () {
      expect(yield* run).toBe("done");
      expect(events).toStrictEqual(["run", "login", "run"]);
    }).pipe(Effect.provide(makeInteractiveModeLayer(true)));
  });

  it.effect("offers no login for a refused robot token", () => {
    const { events, run } = attempt(refusedRobot);
    return Effect.gen(function* () {
      expect(yield* Effect.flip(run)).toBe(refusedRobot);
      expect(events).toStrictEqual(["run"]);
    }).pipe(Effect.provide(makeInteractiveModeLayer(true)));
  });

  it.effect("never prompts when prompts are off", () => {
    const { events, run } = attempt(refusedSession);
    return Effect.gen(function* () {
      expect(yield* Effect.flip(run)).toBe(refusedSession);
      expect(events).toStrictEqual(["run"]);
    }).pipe(Effect.provide(makeInteractiveModeLayer(false)));
  });
});

describe(runCommand, () => {
  it.effect("leaves stdout to the command when it starts a login", () =>
    Effect.gen(function* () {
      // The login stops here, before it would open a browser.
      const services = Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
        makeInteractiveModeLayer(true),
        makeOutputModeLayer(false),
        Layer.mock(ConfigStore, { getWebUrl: Effect.die("no browser in a test") }),
        Layer.mock(AuthStore, {}),
        Layer.mock(ApiClientService, {}),
        Layer.mock(CliRuntime, { argv: [], platform: process.platform }),
      );
      yield* Effect.fail(refusedSession).pipe(runCommand(), Effect.provide(services), Effect.exit);
      expect((yield* TestConsole.errorLines).join("\n")).toContain("Authentication required.");
      expect(yield* TestConsole.logLines).toStrictEqual([]);
    }),
  );
});
