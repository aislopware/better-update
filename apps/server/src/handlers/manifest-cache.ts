import { Effect } from "effect";

import { ManifestCacheStorage } from "../cloudflare/manifest-cache-storage";
import { isResponseType } from "../protocol/response-type";

import type { ResponseType } from "../protocol/response-type";

export type { ResponseType } from "../protocol/response-type";

interface CacheMeta {
  readonly updateId: string;
  readonly responseType: ResponseType;
}

interface CachedResponse {
  readonly response: Response;
  readonly updateId: string;
  readonly responseType: ResponseType;
}

const INTERNAL_TTL = 86_400;

export const buildCacheKey = (params: {
  readonly channelId: string;
  readonly cacheVersion: number;
  readonly scopeKey: string;
  readonly projectId: string;
  readonly channelName: string;
  readonly platform: string;
  readonly runtimeVersion: string;
  readonly resolvedBranchId: string;
  readonly multipart: boolean;
  readonly expectSignature: boolean;
}) =>
  // scopeKey sits right after the cache version and before projectId so the
  // segment is stable and human-readable. encodeURIComponent because scopeKey is
  // a URL origin containing ':' and '/' — it must collapse to a single path-safe
  // segment, not spill into extra path parts. Including scopeKey in the key
  // tenant-isolates the cached manifest + protocol metadata along the origin
  // axis (custom domains / re-pointed update URLs), not just the project axis.
  // The channel name and runtime version come from request headers, so they are
  // encoded too: a `/`, `?` or `#` in either must not move the other segments
  // (`a/b` + `c` and `a` + `b/c` would otherwise share a key). The channel id
  // pairs with cache_version: a re-created channel starts again at version 0,
  // and without its (new) id it would read the old channel's entries.
  `https://cache.internal/_cache/v${params.cacheVersion}/channel/${params.channelId}/scope/${encodeURIComponent(params.scopeKey)}/manifest/${params.projectId}/${encodeURIComponent(params.channelName)}/${params.platform}/${encodeURIComponent(params.runtimeVersion)}/${params.resolvedBranchId}/${params.multipart ? "mp" : "json"}/${params.expectSignature ? "sig" : "nosig"}`;

const toCacheEntry = (response: Response, meta: CacheMeta) => {
  const headers = new Headers(response.headers);
  headers.set("cache-control", `public, max-age=${INTERNAL_TTL}`);
  headers.set("x-cache-update-id", meta.updateId);
  headers.set("x-cache-response-type", meta.responseType);
  return new Response(response.clone().body, { status: response.status, headers });
};

const fromCacheEntry = (cached: Response) => {
  const headers = new Headers(cached.headers);
  headers.delete("x-cache-update-id");
  headers.delete("x-cache-response-type");
  headers.set("cache-control", "private, max-age=0");
  return new Response(cached.body, { status: cached.status, headers });
};

export const matchCachedResponse = (
  cacheKey: string,
): Effect.Effect<CachedResponse | null, never, ManifestCacheStorage> =>
  Effect.gen(function* () {
    const storage = yield* ManifestCacheStorage;
    const cached = yield* storage.match(cacheKey);
    if (!cached) {
      return null;
    }

    const cachedResponseType = cached.headers.get("x-cache-response-type");
    const responseType = isResponseType(cachedResponseType) ? cachedResponseType : "manifest";
    // A "nothing published" entry carries no update id; every other entry must.
    if (responseType === "no_update") {
      return { response: fromCacheEntry(cached), updateId: "", responseType };
    }
    const cachedUpdateId = cached.headers.get("x-cache-update-id");
    if (cachedUpdateId === null || cachedUpdateId.length === 0) {
      return null;
    }
    return { response: fromCacheEntry(cached), updateId: cachedUpdateId, responseType };
  });

export const storeCachedResponse = (cacheKey: string, response: Response, meta: CacheMeta) =>
  Effect.gen(function* () {
    const storage = yield* ManifestCacheStorage;
    yield* storage.put(cacheKey, toCacheEntry(response, meta));
  });

/**
 * Remember that nothing is published for this key's (branch, platform,
 * runtime). Devices on a runtime with no OTA update poll as often as any
 * other, and without this entry each poll re-queried D1 for candidates. A
 * publish bumps the channel's `cache_version`, which is part of the key, so
 * the entry can never hide a new update. Stored as a 200 sentinel (the Cache
 * API's support for storing a 204 is not something to lean on); a hit is
 * answered with a fresh 204.
 */
export const storeNoUpdate = (cacheKey: string) =>
  storeCachedResponse(cacheKey, new Response(null, { status: 200 }), {
    updateId: "",
    responseType: "no_update",
  });
