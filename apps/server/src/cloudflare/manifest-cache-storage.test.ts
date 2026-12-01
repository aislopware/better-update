import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { provideCloudflareRequestContext } from "./context";
import { CACHE_MATCH_TIMEOUT_MS, makeManifestCacheStorage } from "./manifest-cache-storage";

/** A CacheStorage whose single cache answers with the given behaviour. */
const storageWith = (cache: Partial<Cache>): CacheStorage =>
  ({ open: async () => cache as Cache }) as unknown as CacheStorage;

const pending: Promise<never>[] = [];
const ctx = {
  waitUntil: (promise: Promise<never>) => {
    pending.push(promise);
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;
const env = { DB: { withSession: () => ({}) } } as unknown as Env;
const withCtx = <Value>(effect: Effect.Effect<Value>) =>
  provideCloudflareRequestContext(effect, env, ctx, new Request("https://example.com/"));

describe(makeManifestCacheStorage, () => {
  it.effect("returns the cached response on a hit", () =>
    Effect.gen(function* () {
      const storage = makeManifestCacheStorage(
        storageWith({ match: async () => new Response("hit") }),
      );
      const cached = yield* storage.match("https://cache.internal/k");
      expect(yield* Effect.promise(async () => cached?.text())).toBe("hit");
    }),
  );

  it.effect("treats a Cache API error as a miss instead of failing the manifest", () =>
    Effect.gen(function* () {
      const storage = makeManifestCacheStorage(
        storageWith({
          match: async () => {
            throw new Error("cache unavailable");
          },
        }),
      );
      expect(yield* storage.match("https://cache.internal/k")).toBeNull();
    }),
  );

  it.effect("treats a lookup slower than the budget as a miss", () =>
    Effect.gen(function* () {
      const storage = makeManifestCacheStorage(
        storageWith({ match: async () => new Promise<never>(() => {}) }),
      );
      const fiber = yield* Effect.forkChild(storage.match("https://cache.internal/k"));
      yield* TestClock.adjust(CACHE_MATCH_TIMEOUT_MS);
      expect(yield* Fiber.join(fiber)).toBeNull();
    }),
  );

  it("drops a failed background write without rejecting waitUntil", async () => {
    pending.length = 0;
    const storage = makeManifestCacheStorage(
      storageWith({
        put: async () => {
          throw new Error("quota");
        },
      }),
    );
    await Effect.runPromise(withCtx(storage.put("https://cache.internal/k", new Response("body"))));
    expect(pending).toHaveLength(1);
    await expect(Promise.all(pending)).resolves.toBeDefined();
  });
});
