import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestConsole } from "effect/testing";

import { CommandName } from "../lib/command-output";
import { InteractiveProhibitedError } from "../lib/exit-codes";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { makeOutputModeLayer } from "../lib/output-mode";
import { promptText } from "../lib/prompts";
import { CliRuntime } from "../services/cli-runtime";
import { exitWith } from "./command-exit";

// Capture setExitCode without touching process.exitCode.
const exitCodeStub = () => {
  const codes: number[] = [];
  return {
    codes,
    layer: Layer.succeed(CliRuntime, {
      argv: [],
      platform: "linux",
      cwd: Effect.succeed("/"),
      // getEnv's interface returns Effect<string | undefined>; undefined is the success value,
      // Effect.void breaks the Layer.succeed typecheck
      getEnv: () => Effect.succeed(undefined),
      homeDirectory: Effect.succeed("/"),
      userName: Effect.succeed("test"),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: (code: number) =>
        Effect.sync(() => {
          codes.push(code);
        }),
    }),
  };
};

// `it.effect` installs `TestConsole`, so `Console.log`/`Console.error` never
// reach the real console and are read back off the service instead of a spy.
describe("exitWith (OutputMode-aware error emission)", () => {
  const commandName = Layer.succeed(CommandName, "update.publish");

  it.effect("JSON mode emits the error envelope on stdout + sets exit code, no stderr", () => {
    const runtime = exitCodeStub();
    return Effect.gen(function* () {
      yield* exitWith(2, {
        tag: "InteractiveProhibitedError",
        message: "Provide the value via a flag, run with --interactive, or unset CI.",
      });
      expect(yield* TestConsole.errorLines).toStrictEqual([]);
      const logLines = yield* TestConsole.logLines;
      expect(logLines).toHaveLength(1);
      const printed = String(logLines[0]);
      expect(printed).not.toContain("\n");
      const parsed = JSON.parse(printed) as Record<string, unknown>;
      expect(parsed).toMatchObject({
        schemaVersion: 1,
        ok: false,
        command: "update.publish",
        error: {
          code: 2,
          tag: "InteractiveProhibitedError",
          message: "Provide the value via a flag, run with --interactive, or unset CI.",
        },
      });
      expect(runtime.codes).toStrictEqual([2]);
    }).pipe(Effect.provide(Layer.mergeAll(makeOutputModeLayer(true), runtime.layer, commandName)));
  });

  it.effect("JSON mode surfaces the hint when present", () => {
    const runtime = exitCodeStub();
    return Effect.gen(function* () {
      yield* exitWith(1, {
        tag: "MissingCredentialsError",
        message: "No credentials configured.",
        hint: "Run `better-update credentials configure`.",
      });
      const logLines = yield* TestConsole.logLines;
      const parsed = JSON.parse(String(logLines[0])) as {
        error: { hint?: string };
      };
      expect(parsed.error.hint).toBe("Run `better-update credentials configure`.");
    }).pipe(Effect.provide(Layer.mergeAll(makeOutputModeLayer(true), runtime.layer, commandName)));
  });

  it.effect("human mode prints the hint after the message, then the detail", () => {
    const runtime = exitCodeStub();
    return Effect.gen(function* () {
      const failure = {
        tag: "MissingCredentialsError",
        message: "No iOS build credentials for com.example.app.",
        hint: "Run `better-update credentials generate` first.",
      };
      yield* exitWith(5, failure);
      yield* exitWith(5, { ...failure, detail: "ios is live" });
      expect(yield* TestConsole.errorLines).toStrictEqual([
        `${failure.message}\n${failure.hint}`,
        `${failure.message}\n${failure.hint}\nios is live`,
      ]);
    }).pipe(Effect.provide(Layer.mergeAll(makeOutputModeLayer(false), runtime.layer, commandName)));
  });

  it.effect("human mode prints the plain message on stderr, no envelope", () => {
    const runtime = exitCodeStub();
    return Effect.gen(function* () {
      yield* exitWith(3, { tag: "AuthRequiredError", message: "Not authenticated." });
      expect(yield* TestConsole.logLines).toStrictEqual([]);
      expect(yield* TestConsole.errorLines).toStrictEqual(["Not authenticated."]);
      expect(runtime.codes).toStrictEqual([3]);
    }).pipe(Effect.provide(Layer.mergeAll(makeOutputModeLayer(false), runtime.layer, commandName)));
  });
});

describe("prompt gating under InteractiveMode { allow: false }", () => {
  it.effect("promptText fails fast with the actionable InteractiveProhibitedError, no hang", () =>
    Effect.gen(function* () {
      const error = yield* promptText("Project name").pipe(
        // Tight timeout proves it FAILS rather than blocking on the terminal.
        Effect.timeoutOrElse({
          duration: "1 second",
          orElse: () => Effect.fail(new InteractiveProhibitedError({ message: "hung" })),
        }),
        Effect.flip,
      );
      expect(error).toBeInstanceOf(InteractiveProhibitedError);
      expect(error.message).toContain("non-interactively");
      expect(error.message).toContain("Provide the value via a flag");
    }).pipe(Effect.provide(Layer.mergeAll(makeInteractiveModeLayer(false), NodeServices.layer))),
  );
});
