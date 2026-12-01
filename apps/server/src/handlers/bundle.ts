import { Effect, Layer, Match } from "effect";

import { resolveBundle } from "../application/resolve-bundle";
import { makeD1Session, makeReplicaD1Session, provideCloudflareEnv } from "../cloudflare/context";
import { trackDelivery } from "../cloudflare/delivery-runtime";
import { bundleCacheTags } from "../domain/cache-tags";
import {
  isFullBundleSharedCacheable,
  parsePatchRequest,
  patchResponseHeaders,
} from "../protocol/patch-negotiation";
import { BundleRepoLive, ManifestRepoLive } from "../repositories";

import type { BundleResolution } from "../application/resolve-bundle";
import type { PatchRequest } from "../protocol/patch-negotiation";

// Imperative shell for the Expo OTA bundle route (RFC-3229 / A-IM bsdiff
// content negotiation). The launch asset URL in the manifest now points here
// (see protocol/manifest-builder.ts) so the Worker — not the CDN — can decide
// whether to serve a precomputed bsdiff patch or the full bundle.
//
// Pure selection (which base id, the R2 key, patch-vs-full) lives in protocol/
// + application/resolve-bundle.ts; this handler only parses the request,
// resolves the decision, and turns it into a Response. No throw — misses map to
// a 404 Response.

// Bundle/patch bodies are opaque binary. application/octet-stream is the
// content-type the zone Compression Rule targets (see P4 / the ops doc).
const BUNDLE_CONTENT_TYPE = "application/octet-stream";

// Full bundles are content-addressed by hash — identical for every requester —
// so they are safe to cache forever.
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

// The same bytes, but kept out of every SHARED cache (Workers Cache, proxies)
// while the device's own HTTP cache may still keep them. Used for a full bundle
// answered to a request that could have taken a patch: see
// isFullBundleSharedCacheable for why that copy must not be shared.
const PRIVATE_IMMUTABLE_CACHE_CONTROL = "private, max-age=31536000, immutable";

// A-IM content negotiation means this ONE bundle URL returns DIFFERENT bodies
// depending on whether the client advertised `a-im: bsdiff` and which base update
// it holds. Without protection, a cache could replay a cached PATCH body for a
// later FULL (no-`a-im`) request — the device would treat the bsdiff patch as a
// full bundle, fail its SHA-256 integrity check, and brick the update.
//
// TWO layers defend against this:
//   - `Vary` (here) keys every Vary-honoring cache on the negotiation inputs:
//     Workers Cache (the HTTP cache in front of this Worker, which keeps one
//     variant per distinct value of each listed request header), standards-
//     compliant intermediaries, and the Android OkHttp client cache.
//   - `no-store` on patch responses (below), so a patch is never stored at all —
//     including by a cache that does NOT honour Vary on custom headers (the zone
//     CDN cache, should the route ever be fronted by one).
const BUNDLE_VARY = "a-im, expo-current-update-id, expo-embedded-update-id";

// Patch bodies are negotiated per-request (the base depends on what the device
// currently holds), so no shared cache may ever treat one as reusable.
const PATCH_CACHE_CONTROL = "no-store";

// The 404 must never be cached: with Workers Cache enabled a stored miss for a
// just-published (still-replicating) update would keep 404ing devices after the
// row lands.
const notFoundResponse = (): Response =>
  Response.json(
    { code: "NOT_FOUND", message: "Bundle not found" },
    { status: 404, headers: { "cache-control": "no-store" } },
  );

// IMPORTANT: do NOT set `content-encoding` on bundle/patch responses.
// zstd/gzip is applied at the Cloudflare edge via the zone Compression Rule
// (Android FileDownloader decodes zstd as of expo-updates 56.0.14). Setting
// content-encoding here would mark the body as already-encoded and block the
// edge from compressing it. See docs/specs/server/19-bundle-diffing.md.
const blobResponse = (
  blob: { readonly body: ReadableStream | null; readonly size: number },
  extraHeaders: Readonly<Record<string, string>>,
  // RFC-3229 status. 200 by default; a patch may opt into 226 IM Used (see
  // toResponse / EMIT_HTTP_226). Both are 2xx and the device accepts either.
  status = 200,
): Response => {
  const headers = new Headers({
    "content-type": BUNDLE_CONTENT_TYPE,
    "cache-control": IMMUTABLE_CACHE_CONTROL,
    "content-length": blob.size.toString(),
    vary: BUNDLE_VARY,
    // A patch passes `cache-control: no-store` via extraHeaders, overriding the
    // immutable default below; full bundles keep it.
    ...extraHeaders,
  });
  return new Response(blob.body, { status, headers });
};

// HTTP 226 "IM Used" (RFC 3229): the response is a delta (bsdiff patch) of the
// requested instance. Opt-in only — 200 stays the default for patches.
const HTTP_226_IM_USED = 226;

// Pure status selection: 226 ONLY for kind:"patch" when the opt-in flag is set;
// 200 for full bundles always, and for patches when the flag is off. patchResponseHeaders (im:bsdiff + expo-base-update-id) is identical either way.
// Full bundles additionally carry `Cache-Tag` so an explicit update-group
// delete can purge their Workers Cache copies (domain/cache-tags.ts) —
// key-side invalidation (cache_version) never reaches a URL-keyed front cache.
// Patches are no-store, so a tag on them would never be stored.
// `sharedCacheable` (isFullBundleSharedCacheable) picks between the public and
// the private full-bundle response; a private one is never stored, so untagged.
export const toResponse = (options: {
  readonly emit226: boolean;
  readonly cacheTags: string;
  readonly sharedCacheable: boolean;
}) =>
  Match.type<BundleResolution>().pipe(
    Match.discriminator("kind")("not-found", () => notFoundResponse()),
    Match.discriminator("kind")("patch", (resolution) =>
      blobResponse(
        resolution.blob,
        { ...patchResponseHeaders(resolution.baseUpdateId), "cache-control": PATCH_CACHE_CONTROL },
        options.emit226 ? HTTP_226_IM_USED : 200,
      ),
    ),
    Match.discriminator("kind")("full", (resolution) =>
      blobResponse(
        resolution.blob,
        options.sharedCacheable
          ? { "cache-tag": options.cacheTags }
          : { "cache-control": PRIVATE_IMMUTABLE_CACHE_CONTROL },
      ),
    ),
    Match.exhaustive,
  );

const BundleServicesLive = Layer.mergeAll(ManifestRepoLive, BundleRepoLive);

const resolve = (patchRequest: PatchRequest, projectId: string, updateId: string) =>
  resolveBundle({
    request: patchRequest,
    projectId,
    updateId,
  }).pipe(Effect.provide(BundleServicesLive));

/**
 * Resolve on the nearest D1 replica, and once more on the primary when that
 * finds nothing. A device asks for the bundle right after the manifest named
 * it, and the replica this request lands on may not have the update row yet:
 * a just-published update must never 404. Genuine misses are rare enough that
 * the second lookup costs nothing in aggregate.
 */
export const resolveReplicaFirst = async (
  lookup: (start: "replica" | "primary") => Promise<BundleResolution>,
): Promise<BundleResolution> => {
  const fromReplica = await lookup("replica");
  return fromReplica.kind === "not-found" ? lookup("primary") : fromReplica;
};

export const handleBundleRequest = async (
  request: Request,
  env: Env,
  _ctx: ExecutionContext,
  projectId: string,
  updateId: string,
): Promise<Response> => {
  const startTime = Date.now();
  const patchRequest = parsePatchRequest(request.headers);
  const resolution = await resolveReplicaFirst(async (start) =>
    Effect.runPromise(
      provideCloudflareEnv(
        resolve(patchRequest, projectId, updateId),
        env,
        start === "replica" ? makeReplicaD1Session(env) : makeD1Session(env),
      ),
    ),
  );
  // Fire-and-forget, after the decision and before the Response: what the
  // manifest dataset cannot see is which of patch/full/404 a device actually
  // received, and how many bytes that cost.
  //
  // Known gap: a full bundle answered by Workers Cache never reaches this line.
  // That cache runs BEFORE the Worker (cloudflare.config.ts `cache.enabled`), so
  // a hit invokes no code and writes no data point. It only affects requests
  // that cannot take a patch (isFullBundleSharedCacheable); patches and
  // patch-capable fallbacks are never stored, so they are always counted.
  // Counting hits needs a source outside the Worker: zone HTTP-request
  // analytics or Logpush filtered on this path + `CacheCacheStatus`, or giving
  // up the front cache for an in-Worker Cache API lookup (pays an invocation
  // per download).
  trackDelivery({ env, projectId, updateId, request: patchRequest, resolution, startTime });
  // Opt-in 226 emission, gated by the EMIT_HTTP_226 var (Cloudflare vars are
  // strings). Default "false"/absent -> 200 for patches. Only affects the
  // status line; the patch headers + body are identical to the 200 path.
  return toResponse({
    emit226: env.EMIT_HTTP_226 === "true",
    cacheTags: bundleCacheTags({ projectId, updateId }).join(","),
    sharedCacheable: isFullBundleSharedCacheable(patchRequest, updateId),
  })(resolution);
};
