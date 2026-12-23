import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer, Sink, Stdio } from "effect";
import { TestTerminal } from "effect/testing";

import { makeInteractiveModeLayer } from "./interactive-mode";
import { PromptTerminalLive } from "./prompt-terminal";
import { promptText } from "./prompts";

/** Answers a prompt, and returns what it drew on each stream. */
const ask = (stdoutIsTerminal: boolean) =>
  Effect.gen(function* () {
    const stderr: string[] = [];
    const services = PromptTerminalLive.pipe(
      Layer.provide(
        Stdio.layerTest({
          stdoutIsTerminal: Effect.succeed(stdoutIsTerminal),
          stderr: () =>
            Sink.forEach((chunk) =>
              Effect.sync(() => {
                stderr.push(String(chunk));
              }),
            ),
        }),
      ),
      Layer.merge(makeInteractiveModeLayer(true)),
    );
    yield* TestTerminal.inputText("example\n");
    const answer = yield* promptText("Name").pipe(Effect.provide(services));
    return { answer, stdout: (yield* TestTerminal.output).join(""), stderr: stderr.join("") };
  }).pipe(Effect.provide(Layer.merge(NodeServices.layer, TestTerminal.layer())));

describe("the terminal of a prompt", () => {
  it.effect("draws on stderr when stdout is redirected", () =>
    Effect.gen(function* () {
      const { answer, stdout, stderr } = yield* ask(false);
      expect(answer).toBe("example");
      expect(stdout).toBe("");
      expect(stderr).toContain("Name");
    }),
  );

  it.effect("draws on stdout when that is a terminal", () =>
    Effect.gen(function* () {
      const { answer, stdout, stderr } = yield* ask(true);
      expect(answer).toBe("example");
      expect(stdout).toContain("Name");
      expect(stderr).toBe("");
    }),
  );
});
