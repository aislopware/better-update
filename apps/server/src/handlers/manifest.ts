import { Clock, Data, Effect, Match } from "effect";

import { makeD1Session, provideCloudflareRequestContext } from "../cloudflare/context";
import { manifestRuntime } from "../cloudflare/manifest-runtime";
import { matchesFilters, skipFailedUpdates } from "../domain/manifest-filters";
import { isReplicaFresh } from "../domain/replica-freshness";
import { deriveScopeKey } from "../domain/scope-key";
import {
  dropUnsignedWhenExpected,
  isUnsignedButSignatureExpected,
} from "../domain/signature-policy";
import { runtimeVersionError } from "../domain/update-publish-validation";
import { isSameForEveryDevice, resolveUpdateRollout } from "../domain/update-rollout";
import { parseProtocolHeaders } from "../protocol/headers";
import { parseManifestFiltersJson } from "../protocol/sfv";
import { ManifestRepo } from "../repositories/manifest";
import { resolveBranchId } from "./branch-resolution";
import {
  buildCacheKey,
  matchCachedResponse,
  storeCachedResponse,
  storeNoUpdate,
} from "./manifest-cache";
import { emitManifestFilters, responseTypeFor } from "./manifest-helpers";
import { ManifestServicesLive } from "./manifest-layer";
import {
  buildDirectiveResponse,
  buildManifestFromData,
  certChainParts,
  extensionsPart,
  jsonError,
  jsonManifestResponse,
  multipartResponse,
  noContent,
  parseJson,
  signatureFor,
  signedPart,
  supportsAny,
  supportsMultipart,
} from "./manifest-render";

import type { CryptoService } from "../domain/crypto-service";
import type { BadRequest, NotFound } from "../errors";
import type { Platform } from "../models";
import type { ProtocolHeaders } from "../protocol/headers";
import type { ChannelRow, UpdateRow } from "../repositories/manifest";
import type { ManifestFilters, TrackManifestResponse } from "./manifest-helpers";
import type { ManifestCacheStorage } from "./manifest-layer";

/**
 * Where a manifest request reads D1 from. `replica`: the nearest read replica,
 * trusted only while its heartbeat is recent (domain/replica-freshness.ts).
 * `primary`: every committed write, at the cost of a round trip to the
 * primary's region (~220 ms from Europe while the primary is in APAC).
 */
export type ManifestReadSource = "replica" | "primary";

/** The replica that answered is behind (or did not know the channel): read the primary instead. */
export class ReplicaBehind extends Data.TaggedError("ReplicaBehind")<{
  readonly reason: "stale" | "channel-unknown";
}> {}

const trackNoUpdate = (branchId: string, track: TrackManifestResponse) => {
  track(branchId, "", "no_update");
  return noContent();
};

const resolveRolledOutUpdate = (params: {
  readonly candidates: readonly UpdateRow[];
  readonly easClientId: string | undefined;
  readonly branchId: string;
  readonly platform: Platform;
  readonly runtimeVersion: string;
}): Effect.Effect<UpdateRow | null, never, ManifestRepo | CryptoService> =>
  Effect.gen(function* () {
    const rolloutResult = yield* resolveUpdateRollout(params.candidates, params.easClientId).pipe(
      Effect.orDie,
    );

    if (rolloutResult === null) {
      return null;
    }

    if (rolloutResult.resolved) {
      return rolloutResult.update;
    }

    if (rolloutResult.needsFallbackQuery) {
      const repo = yield* ManifestRepo;
      return yield* repo.resolveFullyRolledOutUpdate({
        branchId: params.branchId,
        platform: params.platform,
        runtimeVersion: params.runtimeVersion,
      });
    }

    return null;
  });

const buildUpdateResponse = (params: {
  readonly update: UpdateRow;
  readonly projectId: string;
  readonly ph: ProtocolHeaders;
}): Effect.Effect<Response, never, ManifestRepo> =>
  Effect.gen(function* () {
    const { update, projectId, ph } = params;
    const runtime = yield* manifestRuntime;
    const boundary = crypto.randomUUID();
    const useMultipart = supportsMultipart(ph.accept ?? "*/*");

    if (update.is_rollback === 1) {
      if (!useMultipart) {
        return jsonError(406, "NOT_ACCEPTABLE", "Directive requires multipart/mixed");
      }
      return buildDirectiveResponse(update, ph, boundary);
    }

    if (update.manifest_body !== null) {
      // Serve stored manifest_body BYTE-FOR-BYTE — the exact bytes verified at
      // publish (domain/signed-update-verification.ts); never re-rendered.
      const sig = signatureFor(ph, update);
      if (!useMultipart) {
        return jsonManifestResponse(update.manifest_body, sig);
      }
      return multipartResponse(boundary, [
        signedPart("manifest", update.manifest_body, sig),
        ...certChainParts(ph, update),
        extensionsPart,
      ]);
    }

    const repo = yield* ManifestRepo;
    const assetRows = yield* repo.findUpdateAssets({ updateId: update.id });
    return buildManifestFromData({
      update,
      assetRows,
      assetBaseUrl: runtime.assetBaseUrl,
      serverBaseUrl: runtime.serverBaseUrl,
      projectId,
      ph,
      boundary,
      useMultipart,
    });
  });

interface CacheMissParams {
  readonly projectId: string;
  readonly resolvedBranchId: string;
  readonly cacheKey: string;
  readonly ph: ProtocolHeaders;
  readonly filters: ManifestFilters | undefined;
  readonly track: TrackManifestResponse;
}

/** Answer with the chosen update, and store the response when it serves every device alike. */
const answerWithUpdate = (
  params: CacheMissParams & { readonly update: UpdateRow; readonly cacheable: boolean },
): Effect.Effect<Response, never, ManifestRepo | ManifestCacheStorage> =>
  Effect.gen(function* () {
    const { update, cacheable, projectId, resolvedBranchId, cacheKey, ph, track } = params;
    const isCurrent = ph.currentUpdateId !== undefined && update.id === ph.currentUpdateId;
    if (isCurrent && !cacheable) {
      return trackNoUpdate(resolvedBranchId, track);
    }

    const response = yield* buildUpdateResponse({ update, projectId, ph });
    const responseType = responseTypeFor(update);
    if (cacheable && response.status === 200) {
      yield* storeCachedResponse(cacheKey, response, { updateId: update.id, responseType });
    }

    // Decided after the store: most devices already run the latest update, and
    // without this their polls would never fill the cache.
    if (isCurrent) {
      return trackNoUpdate(resolvedBranchId, track);
    }
    track(resolvedBranchId, update.id, responseType);
    return response;
  });

const handleCacheMiss = (
  params: CacheMissParams,
): Effect.Effect<Response, NotFound, ManifestRepo | ManifestCacheStorage | CryptoService> =>
  Effect.gen(function* () {
    const { resolvedBranchId, cacheKey, ph, filters, track } = params;
    const repo = yield* ManifestRepo;

    const candidates = yield* repo.resolveUpdates({
      branchId: resolvedBranchId,
      platform: ph.platform,
      runtimeVersion: ph.runtimeVersion,
    });

    // EXISTING guard: nothing for this (branch, platform, runtime) at all.
    // Cached, so the next poll skips this query (see storeNoUpdate).
    // Not stored for a runtime version publish refuses (runtimeVersionError):
    // nothing can ever be published for it, and a header of junk values must
    // not fill the Cache API with entries.
    if (candidates.length === 0) {
      if (runtimeVersionError(ph.runtimeVersion) === undefined) {
        yield* storeNoUpdate(cacheKey);
      }
      return trackNoUpdate(resolvedBranchId, track);
    }

    // ANTI-BRICK narrowing (pure, total, never throws). matchesFilters with
    // undefined filters OR undefined metadata returns true, so the no-filter /
    // no-metadata default is permissive — it can only drop updates whose
    // metadata explicitly contradicts a configured server-policy filter.
    const matching = candidates.filter((candidate) =>
      matchesFilters(parseJson(candidate.metadata_json), filters),
    );
    // skipFailedUpdates removes ONLY the ids the device itself just reported as
    // failed; empty recentFailedUpdateIds is identity. The result may be [].
    // dropUnsignedWhenExpected then removes unsigned candidates when the client
    // sent `expo-expect-signature` — serving them unsigned would HARD-FAIL its
    // on-device signature verifier (see domain/signature-policy.ts). Absent the
    // header it is identity.
    const servable = dropUnsignedWhenExpected(
      skipFailedUpdates(matching, ph.recentFailedUpdateIds),
      ph.expectSignature,
    );

    // NEVER-STRAND backstop: if every LIMIT-2 candidate (latest + previous) was
    // filtered out or reported-failed, return 204 (keep running what you have),
    // NOT an error and NOT an empty/garbage manifest. The device's own
    // ErrorRecovery then falls back to its last-known-good / embedded update.
    if (servable.length === 0) {
      return trackNoUpdate(resolvedBranchId, track);
    }

    const update = yield* resolveRolledOutUpdate({
      candidates: servable,
      easClientId: ph.easClientId,
      branchId: resolvedBranchId,
      platform: ph.platform,
      runtimeVersion: ph.runtimeVersion,
    });
    if (update === null) {
      return trackNoUpdate(resolvedBranchId, track);
    }

    // FINAL anti-brick guard. The rollout fallback (resolveFullyRolledOutUpdate)
    // re-queries D1 and bypasses the in-memory servable narrowing above, so
    // re-assert the same invariants on the final pick: reported-failed,
    // filter-excluded, OR unsigned-while-signature-expected (a code-signing client
    // hard-fails on an unsigned manifest) => 204. A pick from `servable` passes
    // trivially.
    if (
      ph.recentFailedUpdateIds.includes(update.id) ||
      !matchesFilters(parseJson(update.metadata_json), filters) ||
      isUnsignedButSignatureExpected(update, ph.expectSignature)
    ) {
      return trackNoUpdate(resolvedBranchId, track);
    }

    // One stored response answers every device on this key, so it may be stored
    // only when the pick does not depend on the device. A device that reported
    // failed ids narrowed the candidates for itself alone. The filters are the
    // tenant's, and scopeKey is part of the key.
    return yield* answerWithUpdate({
      ...params,
      update,
      cacheable: ph.recentFailedUpdateIds.length === 0 && isSameForEveryDevice(servable),
    });
  });

const serveCachedOrFresh = (params: {
  readonly channelId: string;
  readonly cacheVersion: number;
  readonly scopeKey: string;
  readonly projectId: string;
  readonly resolvedBranchId: string;
  readonly accept: string;
  readonly ph: ProtocolHeaders;
  readonly filters: ManifestFilters | undefined;
  readonly track: TrackManifestResponse;
}): Effect.Effect<Response, NotFound, ManifestRepo | ManifestCacheStorage | CryptoService> =>
  Effect.gen(function* () {
    const { channelId, cacheVersion, scopeKey, projectId, resolvedBranchId, accept, ph } = params;
    const { filters, track } = params;
    const cacheKey = buildCacheKey({
      channelId,
      cacheVersion,
      scopeKey,
      projectId,
      channelName: ph.channelName,
      platform: ph.platform,
      runtimeVersion: ph.runtimeVersion,
      resolvedBranchId,
      multipart: supportsMultipart(accept),
      expectSignature: Boolean(ph.expectSignature),
    });
    const cached = yield* matchCachedResponse(cacheKey);
    // The shared cache only ever stores manifests produced with NO failed-ids
    // report (handleCacheMiss gates storeCachedResponse on
    // recentFailedUpdateIds.length === 0), so a cached entry can never itself be
    // poisoned. But a device that just reported the cached update as failed must
    // STILL not be served it: skip the HIT and fall through to handleCacheMiss,
    // which re-resolves over the live candidates with skipFailedUpdates applied
    // (and 204s if nothing is servable). matchesFilters narrowing stays handled
    // server-side too on this fall-through path.
    const cachedIsFailed = cached !== null && ph.recentFailedUpdateIds.includes(cached.updateId);
    if (cached && !cachedIsFailed) {
      if (cached.responseType === "no_update") {
        return trackNoUpdate(resolvedBranchId, track);
      }
      if (ph.currentUpdateId && cached.updateId === ph.currentUpdateId) {
        track(resolvedBranchId, "", "no_update");
        return noContent();
      }
      track(resolvedBranchId, cached.updateId, cached.responseType);
      return cached.response;
    }
    return yield* handleCacheMiss({ projectId, resolvedBranchId, cacheKey, ph, filters, track });
  });

const resolveRequestResponse = (params: {
  readonly channel: ChannelRow;
  readonly scopeKey: string;
  readonly projectId: string;
  readonly resolvedBranchId: string;
  readonly accept: string;
  readonly ph: ProtocolHeaders;
  readonly filters: ManifestFilters | undefined;
  readonly track: TrackManifestResponse;
}): Effect.Effect<Response, NotFound, ManifestRepo | ManifestCacheStorage | CryptoService> => {
  const { channel, scopeKey, projectId, resolvedBranchId, accept, ph, filters, track } = params;
  return serveCachedOrFresh({
    channelId: channel.id,
    cacheVersion: channel.cache_version,
    scopeKey,
    projectId,
    resolvedBranchId,
    accept,
    ph,
    filters,
    track,
  });
};

const serveRequest = (
  request: Request,
  projectId: string,
  readSource: ManifestReadSource,
  startTime: number,
): Effect.Effect<
  Response,
  BadRequest | NotFound | ReplicaBehind,
  ManifestRepo | ManifestCacheStorage | CryptoService
> =>
  Effect.gen(function* () {
    const runtime = yield* manifestRuntime;
    const ph = yield* parseProtocolHeaders(request.headers);
    const accept = ph.accept ?? "*/*";
    if (!supportsAny(accept)) {
      return jsonError(406, "NOT_ACCEPTABLE", "Supported: multipart/mixed, application/expo+json");
    }

    // Surface the channel-name fallback (don't route to `production` silently): a
    // build that ships without `expo-channel-name` in updates.requestHeaders lands
    // here on every poll, so this warns operators to fix the build config. Once
    // per request: a replica attempt warns only once it is the one answering.
    const warnChannelDefaulted = ph.channelDefaulted
      ? Effect.logWarning(
          `expo-channel-name absent for project ${projectId}; defaulting to the "${ph.channelName}" channel`,
        )
      : Effect.void;
    if (readSource === "primary") {
      yield* warnChannelDefaulted;
    }

    // scopeKey is derived server-side, never read from a request header. Fall
    // back to the PUBLIC_API_URL origin for legacy rows whose scope_key is NULL
    // (see migration 0051) — derivation is total so this never throws.
    const fallbackScopeKey = deriveScopeKey({
      updateUrl: `${runtime.serverBaseUrl}/manifest/${projectId}`,
    });
    // The channel AND the per-(project, scopeKey) manifest filters in one D1
    // round trip, the only one a cache hit makes. The filters are both EMITTED
    // on the response (emitManifestFilters) and applied to candidate selection
    // (handleCacheMiss). undefined => no row / no scalar keys => no header +
    // permissive matchesFilters (the safe default).
    const repo = yield* ManifestRepo;
    // On a replica, a missing channel may just not have replicated yet, and a
    // stale heartbeat means the replica may be missing a rollback or delete:
    // both re-read on the primary. Nothing has been tracked or cached yet.
    const channel = yield* repo
      .resolveChannel({ projectId, channelName: ph.channelName, fallbackScopeKey })
      .pipe(
        Effect.mapError((notFound): NotFound | ReplicaBehind =>
          readSource === "replica" ? new ReplicaBehind({ reason: "channel-unknown" }) : notFound,
        ),
      );
    if (
      readSource === "replica" &&
      !isReplicaFresh(channel.heartbeat_at, yield* Clock.currentTimeMillis)
    ) {
      return yield* new ReplicaBehind({ reason: "stale" });
    }
    if (readSource === "replica") {
      yield* warnChannelDefaulted;
    }
    const track = runtime.createTracker({ projectId, ph, startTime });
    const scopeKey = channel.scope_key ?? fallbackScopeKey;
    const filters = parseManifestFiltersJson(channel.manifest_filters_json);

    if (channel.is_paused === 1) {
      return emitManifestFilters(trackNoUpdate(channel.branch_id, track), filters);
    }

    const resolvedBranchId = yield* resolveBranchId(channel, ph);
    const response = yield* resolveRequestResponse({
      channel,
      scopeKey,
      projectId,
      resolvedBranchId,
      accept,
      ph,
      filters,
      track,
    });
    return emitManifestFilters(response, filters);
  });

const toManifestErrorResponse = Match.type<BadRequest | NotFound>().pipe(
  Match.tag("BadRequest", (error) => jsonError(400, "BAD_REQUEST", error.message)),
  Match.tag("NotFound", (error) => jsonError(404, "NOT_FOUND", error.message)),
  Match.exhaustive,
);

/**
 * How long a manifest request may take before the server gives up with a 503.
 * expo-updates holds the app's launch for up to `fallbackToCacheTimeout`
 * waiting on this response and launches what it has the moment the request
 * fails, so a slow D1 must fail fast rather than spend the device's budget.
 * Generous next to a normal request (one D1 round trip on a cache hit, a few
 * on a miss), short next to the 10 s+ a hung query would otherwise cost.
 */
export const MANIFEST_DEADLINE_MS = 3000;

const timedOut = () =>
  Effect.logWarning(
    `Manifest request exceeded ${String(MANIFEST_DEADLINE_MS)} ms; answering 503`,
  ).pipe(
    Effect.as(jsonError(503, "SERVICE_UNAVAILABLE", "Manifest lookup timed out; retry later")),
  );

/** One attempt at a manifest request; request errors become their HTTP answers. */
export const serve = (
  request: Request,
  projectId: string,
  readSource: ManifestReadSource = "primary",
  startTime: number = Date.now(),
): Effect.Effect<Response, ReplicaBehind, ManifestRepo | ManifestCacheStorage | CryptoService> =>
  serveRequest(request, projectId, readSource, startTime).pipe(
    Effect.catchTags({
      BadRequest: (error) => Effect.succeed(toManifestErrorResponse(error)),
      NotFound: (error) => Effect.succeed(toManifestErrorResponse(error)),
    }),
  );

/**
 * Try the replica, re-read on the primary when it is behind, all inside one
 * MANIFEST_DEADLINE_MS: the device's launch budget does not restart with the
 * fallback.
 */
export const serveReplicaFirst = <Requirements>(
  attempt: (readSource: ManifestReadSource) => Effect.Effect<Response, ReplicaBehind, Requirements>,
): Effect.Effect<Response, never, Requirements> =>
  attempt("replica").pipe(
    // A primary read never raises ReplicaBehind.
    Effect.catchTag("ReplicaBehind", () => attempt("primary").pipe(Effect.orDie)),
    Effect.timeoutOrElse({ duration: MANIFEST_DEADLINE_MS, orElse: timedOut }),
  );

export const serveManifest = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  projectId: string,
): Promise<Response> => {
  // Taken once, so analytics latency includes a replica attempt that fell back.
  const startTime = Date.now();
  return Effect.runPromise(
    serveReplicaFirst((readSource) =>
      provideCloudflareRequestContext(
        serve(request, projectId, readSource, startTime).pipe(Effect.provide(ManifestServicesLive)),
        env,
        ctx,
        request,
        // A replica session reads the nearest replica; the primary one sees every
        // committed write (and later queries may use a replica that has caught up
        // with that first read).
        makeD1Session(env, readSource === "replica" ? "first-unconstrained" : undefined),
      ),
    ),
  );
};
