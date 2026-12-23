import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Cause, Effect, Exit, Layer } from "effect";
import { TestTerminal } from "effect/testing";

import { InteractiveProhibitedError } from "./exit-codes";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { promptSelect, promptText } from "./prompts";

/** Scripted terminal over the Node services, so no prompt reads the real stdin. */
const promptLayer = (allow: boolean) =>
  Layer.mergeAll(NodeServices.layer, TestTerminal.layer(), makeInteractiveModeLayer(allow));

describe(promptText, () => {
  it.effect("returns the typed text", () =>
    Effect.gen(function* () {
      yield* TestTerminal.inputText("hello\n");
      expect(yield* promptText("Name")).toBe("hello");
    }).pipe(Effect.provide(promptLayer(true))),
  );

  it.effect("returns the default on a bare enter", () =>
    Effect.gen(function* () {
      yield* TestTerminal.inputKey("enter");
      expect(yield* promptText("Name", { defaultValue: "fallback" })).toBe("fallback");
    }).pipe(Effect.provide(promptLayer(true))),
  );

  it.effect("asks again after `validate` rejects an answer", () =>
    Effect.gen(function* () {
      const seen: (string | undefined)[] = [];
      yield* TestTerminal.inputText("bad\n");
      yield* Effect.replicateEffect(TestTerminal.inputKey("backspace"), 3);
      yield* TestTerminal.inputText("good\n");
      const answer = yield* promptText("Name", {
        validate: (value) => {
          seen.push(value);
          return value === "good" ? undefined : "Say good";
        },
      });
      expect(answer).toBe("good");
      expect(seen).toStrictEqual(["bad", "good"]);
      expect((yield* TestTerminal.output).join("")).toContain("Say good");
    }).pipe(Effect.provide(promptLayer(true))),
  );

  it.effect("interrupts when the user presses escape", () =>
    Effect.gen(function* () {
      yield* TestTerminal.inputKey("escape");
      const exit = yield* Effect.exit(promptText("Name"));
      expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true);
    }).pipe(Effect.provide(promptLayer(true))),
  );

  it.effect("fails with InteractiveProhibitedError when prompts are not allowed", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(promptText("Name"));
      expect(error).toBeInstanceOf(InteractiveProhibitedError);
    }).pipe(Effect.provide(promptLayer(false))),
  );
});

describe(promptSelect, () => {
  it.effect("returns the highlighted choice", () =>
    Effect.gen(function* () {
      yield* TestTerminal.inputKey("down");
      yield* TestTerminal.inputKey("enter");
      const picked = yield* promptSelect("Pick", [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ]);
      expect(picked).toBe("b");
    }).pipe(Effect.provide(promptLayer(true))),
  );
});
