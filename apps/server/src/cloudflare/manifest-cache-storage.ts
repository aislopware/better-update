import { Context, Effect, Layer } from "effect";

import { toDbNull } from "../lib/nullable";
import { cloudflareCtx } from "./context";

const CACHE_NAME = "manifests";

/**
 * The per-colo manifest cache is an optimisation, never a dependency: a lookup
 * that errors or takes longer than this is treated as a miss and the manifest
 * is resolved from D1. A hung Cache API must not hold a launching device.
 */
export const CACHE_MATCH_TIMEOUT_MS = 500;

export interface ManifestCacheStorageService {
  /** The cached response, or `null` on a miss, an error or a slow lookup. */
  readonly match: (cacheKey: string) => Effect.Effect<Response | null>;
  /** Store in the background; a failed write is dropped. */
  readonly put: (cacheKey: string, response: Response) => Effect.Effect<void>;
}

export class ManifestCacheStorage extends Context.Service<
  ManifestCacheStorage,
  ManifestCacheStorageService
>()("server/ManifestCacheStorage") {}

const warn = (operation: string) => (cause: unknown) =>
  Effect.logWarning(`Manifest cache ${operation} failed; serving without the cache`, cause);

/** Build the service over a `CacheStorage` (Workers' `caches`, or a stub in tests). */
export const makeManifestCacheStorage = (storage: CacheStorage): ManifestCacheStorageService => ({
  match: (cacheKey) =>
    Effect.tryPromise(async () => {
      const cache = await storage.open(CACHE_NAME);
      return toDbNull(await cache.match(cacheKey));
    }).pipe(
      Effect.timeoutOrElse({
        duration: CACHE_MATCH_TIMEOUT_MS,
        orElse: () => Effect.fail("timed out" as const),
      }),
      Effect.catch((error) => warn("lookup")(error).pipe(Effect.as(null))),
    ),
  put: (cacheKey, response) =>
    Effect.gen(function* () {
      const ctx = yield* cloudflareCtx;
      const write = Effect.tryPromise(async () => {
        const cache = await storage.open(CACHE_NAME);
        await cache.put(cacheKey, response);
      }).pipe(Effect.catch(warn("write")));
      // @effect-diagnostics-next-line effect/runEffectInsideEffect:off -- legit Cloudflare boundary: ctx.waitUntil takes a Promise, and the write must stay off the response path
      ctx.waitUntil(Effect.runPromise(write));
    }),
});

export const ManifestCacheStorageLive = Layer.sync(ManifestCacheStorage, () =>
  makeManifestCacheStorage(caches),
);
