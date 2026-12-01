import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { R2ReadError } from "../lib/r2-helpers";
import { r2FallibleRead } from "./r2-live";

// r2FallibleRead backs reads that have a fallback (a bsdiff patch, with the full
// bundle behind it). Its budget is what decides how long a device waits before
// the fallback: one quick retry, and a hard cap on the whole read.

const countedRead = <Success>(attempt: (call: number) => Promise<Success>) => {
  const state = { calls: 0 };
  const operation = async () => {
    state.calls += 1;
    return attempt(state.calls);
  };
  return { operation, calls: () => state.calls };
};

describe(r2FallibleRead, () => {
  it.effect("returns the value of a read that succeeds", () =>
    Effect.gen(function* () {
      expect(yield* r2FallibleRead(async () => "object")).toBe("object");
    }),
  );

  it.effect("retries a transient failure once", () =>
    Effect.gen(function* () {
      const read = countedRead(async (call) =>
        call === 1 ? Promise.reject(new Error("blip")) : "object",
      );
      const fiber = yield* Effect.forkChild(r2FallibleRead(read.operation));
      yield* TestClock.adjust("100 millis");
      expect(yield* Fiber.join(fiber)).toBe("object");
      expect(read.calls()).toBe(2);
    }),
  );

  it.effect("fails with R2ReadError after one retry instead of dying", () =>
    Effect.gen(function* () {
      const read = countedRead(async () => {
        throw new Error("R2 unavailable");
      });
      const fiber = yield* Effect.forkChild(Effect.flip(r2FallibleRead(read.operation)));
      yield* TestClock.adjust("100 millis");
      const error = yield* Fiber.join(fiber);
      expect(error).toBeInstanceOf(R2ReadError);
      expect(read.calls()).toBe(2);
    }),
  );

  it.effect("gives up on a read that never settles once the budget runs out", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.flip(
          r2FallibleRead(
            async () =>
              new Promise<never>(() => {
                // Never settles: a hung R2 call.
              }),
          ),
        ),
      );
      yield* TestClock.adjust("1 second");
      const error = yield* Fiber.join(fiber);
      expect(error).toStrictEqual(new R2ReadError({ cause: "timeout" }));
    }),
  );

  it.effect("hands a value that arrives after the budget to discardLate", () =>
    Effect.gen(function* () {
      const late = Promise.withResolvers<string>();
      const discarded: string[] = [];
      const fiber = yield* Effect.forkChild(
        Effect.flip(
          r2FallibleRead(
            async () => late.promise,
            (value) => discarded.push(value),
          ),
        ),
      );
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(fiber)).toStrictEqual(new R2ReadError({ cause: "timeout" }));

      late.resolve("object");
      yield* Effect.promise(async () => late.promise);
      yield* Effect.yieldNow;
      expect(discarded).toStrictEqual(["object"]);
    }),
  );

  it.effect("does not discard a value it returned", () =>
    Effect.gen(function* () {
      const discarded: string[] = [];
      expect(
        yield* r2FallibleRead(
          async () => "object",
          (value) => discarded.push(value),
        ),
      ).toBe("object");
      expect(discarded).toStrictEqual([]);
    }),
  );
});
