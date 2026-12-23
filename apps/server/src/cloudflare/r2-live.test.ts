import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { R2ReadError } from "../lib/r2-helpers";
import { BuildStorageRepo, BuildStorageRepoLive } from "../repositories/build-storage";
import { BundleRepo, BundleRepoLive } from "../repositories/bundle";
import { AssetStorage, AssetStorageLive } from "./asset-storage";
import { BuildRuntime, BuildRuntimeLive } from "./build-runtime";
import { provideCloudflareEnv } from "./context";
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

/** Enforces R2's documented limit of 1000 keys per delete, which miniflare does not. */
const strictBucket = () => {
  const calls: string[][] = [];
  const bucket = {
    delete: async (keys: string | string[]) => {
      const batch = [keys].flat();
      if (batch.length > 1000) {
        throw new Error("delete: Too many keys");
      }
      calls.push(batch);
    },
  };
  return { bucket, calls };
};

const deleteAdapters = [
  [
    "AssetStorage",
    (keys: readonly string[]) =>
      AssetStorage.use((port) => port.deleteObjects({ keys })).pipe(
        Effect.provide(AssetStorageLive),
      ),
  ],
  [
    "BuildRuntime",
    (keys: readonly string[]) =>
      BuildRuntime.use((port) => port.deleteObjects({ keys })).pipe(
        Effect.provide(BuildRuntimeLive),
      ),
  ],
  [
    "BundleRepo",
    (keys: readonly string[]) =>
      BundleRepo.use((port) => port.deleteObjects({ keys })).pipe(Effect.provide(BundleRepoLive)),
  ],
  [
    "BuildStorageRepo",
    (keys: readonly string[]) =>
      BuildStorageRepo.use((port) => port.deleteObjects({ keys })).pipe(
        Effect.provide(BuildStorageRepoLive),
      ),
  ],
] as const;

const runDelete = async (effect: Effect.Effect<void>, bucket: object) =>
  Effect.runPromise(
    provideCloudflareEnv(effect, {
      ASSETS_BUCKET: bucket,
      BUILD_BUCKET: bucket,
      DB: { withSession: () => ({}) },
    } as unknown as Env),
  );

describe.each(deleteAdapters)("%s.deleteObjects", (_name, deleteObjects) => {
  it("splits the keys to the limit of one R2 call", async () => {
    const { bucket, calls } = strictBucket();
    const keys = Array.from({ length: 2001 }, (_unused, index) => `key-${index}`);
    await runDelete(deleteObjects(keys), bucket);
    expect(calls.map((batch) => batch.length)).toStrictEqual([1000, 1000, 1]);
    expect(calls.flat()).toStrictEqual(keys);
  });

  it("makes no R2 call without keys", async () => {
    const { bucket, calls } = strictBucket();
    await runDelete(deleteObjects([]), bucket);
    expect(calls).toStrictEqual([]);
  });
});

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
