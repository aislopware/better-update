import { it } from "@effect/vitest";
import { Effect, Ref, Semaphore } from "effect";

import { oncePerBuild, unlessParallel } from "./optional-mutex";

/** How many times `wrap` lets a counting effect run. */
const runs = (wrap: (self: Effect.Effect<void>) => Effect.Effect<void>) =>
  Effect.gen(function* () {
    const count = yield* Ref.make(0);
    yield* wrap(Ref.update(count, (value) => value + 1));
    return yield* Ref.get(count);
  });

describe(unlessParallel, () => {
  it.effect("runs outside --platform all and skips inside it", () =>
    Effect.gen(function* () {
      const mutex = yield* Semaphore.make(1);
      expect(yield* runs(unlessParallel(undefined))).toBe(1);
      expect(yield* runs(unlessParallel(mutex))).toBe(0);
    }),
  );
});

describe(oncePerBuild, () => {
  it.effect("runs for a one-platform build and on iOS only under --platform all", () =>
    Effect.gen(function* () {
      const mutex = yield* Semaphore.make(1);
      expect(yield* runs(oncePerBuild(undefined, "android"))).toBe(1);
      expect(yield* runs(oncePerBuild(mutex, "ios"))).toBe(1);
      expect(yield* runs(oncePerBuild(mutex, "android"))).toBe(0);
    }),
  );
});
