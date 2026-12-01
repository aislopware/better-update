import { Context, Effect, Layer } from "effect";

import { cloudflareCtx } from "./context";

/**
 * Port for purging Workers Cache — the HTTP cache Cloudflare places in FRONT of
 * the Worker (`cache.enabled` in cloudflare.config.ts). This is a different layer
 * than the internal Cache API used by ManifestCacheStorage: Workers Cache
 * stores whole responses keyed by URL before the Worker even runs, so key-side
 * versioning (cache_version) cannot invalidate it — only an explicit tag purge
 * can evict a stored copy early.
 */
/**
 * How long after a delete's first purge to purge again. A response already
 * streaming from the Worker when the first purge ran is stored once it
 * completes; a few seconds covers a bundle download in flight.
 */
export const PURGE_REPEAT_AFTER_MS = 5000;

export interface PurgeOptions {
  /**
   * Purge the same tags again this long after the first purge. A response
   * already streaming when the first purge ran can still be stored after it;
   * the second purge evicts that copy.
   */
  readonly repeatAfterMs?: number;
}

export interface WorkersCacheService {
  readonly purgeTags: (tags: readonly string[], options?: PurgeOptions) => Effect.Effect<void>;
}

const sleep = async (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export class WorkersCache extends Context.Service<WorkersCache, WorkersCacheService>()(
  "server/WorkersCache",
) {}

export const WorkersCacheLive = Layer.succeed(WorkersCache, {
  purgeTags: (tags, options) =>
    Effect.gen(function* () {
      if (tags.length === 0) {
        return;
      }
      const ctx = yield* cloudflareCtx;
      // `ctx.cache` is absent when Workers Cache is not enabled for this worker
      // (local dev, vitest-plugin, preview) — purging is then a no-op.
      const { cache } = ctx;
      if (!cache) {
        return;
      }
      // Best-effort by design: purge shares the zone purge-API rate limiter, so
      // a rejected purge must never fail the request that triggered it — the
      // stale entry then simply ages out via its TTL.
      const purge = async () =>
        cache.purge({ tags: [...tags] }).then(
          () => undefined,
          () => undefined,
        );
      ctx.waitUntil(purge());
      if (options?.repeatAfterMs !== undefined) {
        ctx.waitUntil(sleep(options.repeatAfterMs).then(purge));
      }
    }),
});
