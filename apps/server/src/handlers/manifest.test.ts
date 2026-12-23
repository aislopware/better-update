import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { provideCloudflareRequestContext } from "../cloudflare/context";
import { CryptoServiceLive } from "../cloudflare/crypto-service";
import { ManifestCacheStorage } from "../cloudflare/manifest-cache-storage";
import { CryptoService } from "../domain/crypto-service";
import { MAX_REPLICA_LAG_MS } from "../domain/replica-freshness";
import { NotFound } from "../errors";
import { ManifestRepo } from "../repositories/manifest";
import { MANIFEST_DEADLINE_MS, ReplicaBehind, serve, serveReplicaFirst } from "./manifest";

import type { ChannelRow, ManifestRepository, UpdateRow } from "../repositories/manifest";
import type { ManifestReadSource } from "./manifest";

const env = {
  DB: { withSession: () => ({}) },
  ASSET_CDN_URL: "https://assets.example.com",
  PUBLIC_API_URL: "https://updates.example.com",
} as unknown as Env;
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

const manifestRequest = (runtimeVersion = "1.0.0") =>
  new Request("https://updates.example.com/manifest/proj-1", {
    headers: {
      "expo-protocol-version": "1",
      "expo-platform": "ios",
      "expo-runtime-version": runtimeVersion,
      "expo-channel-name": "production",
      accept: "multipart/mixed",
    },
  });

/** Run `serve` against a repo whose channel lookup behaves as given; nothing else is reached. */
const serveWith = (
  resolveChannel: ManifestRepository["resolveChannel"],
  readSource: ManifestReadSource = "primary",
) => {
  const request = manifestRequest();
  return provideCloudflareRequestContext(
    serve(request, "proj-1", readSource).pipe(
      Effect.provideService(ManifestRepo, {
        resolveChannel,
        resolveUpdates: () => Effect.succeed([]),
      } as unknown as ManifestRepository),
      Effect.provideService(ManifestCacheStorage, {
        match: () => Effect.succeed(null),
        put: () => Effect.void,
      }),
      Effect.provideService(CryptoService, {} as never),
    ),
    env,
    ctx,
    request,
  );
};

describe("manifest deadline", () => {
  it.effect("answers 503 instead of holding the device when D1 hangs", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(serveReplicaFirst(() => serveWith(() => Effect.never)));
      yield* TestClock.adjust(MANIFEST_DEADLINE_MS);
      const response = yield* Fiber.join(fiber);
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).not.toContain("public");
    }),
  );

  it.effect("does not cut a request that answers inside the deadline", () =>
    Effect.gen(function* () {
      const slowNotFound: ManifestRepository["resolveChannel"] = () =>
        Effect.sleep(MANIFEST_DEADLINE_MS - 1).pipe(
          Effect.andThen(Effect.fail(new NotFound({ message: "Channel not found" }))),
        );
      const fiber = yield* Effect.forkChild(serveReplicaFirst(() => serveWith(slowNotFound)));
      yield* TestClock.adjust(MANIFEST_DEADLINE_MS);
      expect((yield* Fiber.join(fiber)).status).toBe(404);
    }),
  );

  // The fallback must not restart the device's budget.
  it.effect("counts a replica attempt that fell back against the same deadline", () =>
    Effect.gen(function* () {
      const attempts: string[] = [];
      const fiber = yield* Effect.forkChild(
        serveReplicaFirst((readSource) => {
          attempts.push(readSource);
          return readSource === "replica"
            ? Effect.sleep(MANIFEST_DEADLINE_MS - 1).pipe(
                Effect.andThen(Effect.fail(new ReplicaBehind({ reason: "stale" }))),
              )
            : Effect.never;
        }),
      );
      yield* TestClock.adjust(MANIFEST_DEADLINE_MS);
      expect((yield* Fiber.join(fiber)).status).toBe(503);
      expect(attempts).toStrictEqual(["replica", "primary"]);
    }),
  );
});

const channel: ChannelRow = {
  id: "chan-1",
  branch_id: "branch-1",
  branch_mapping_json: null,
  cache_version: 0,
  is_paused: 0,
  scope_key: "https://updates.example.com",
  manifest_filters_json: null,
  heartbeat_at: null,
};

describe("replica reads", () => {
  const NOW = 1_800_000_000_000;
  const withHeartbeat = (heartbeatAt: number | null) => () =>
    Effect.succeed({ ...channel, heartbeat_at: heartbeatAt });

  it.effect("answers from a replica whose heartbeat is recent", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const response = yield* serveWith(withHeartbeat(NOW - MAX_REPLICA_LAG_MS), "replica");
      expect(response.status).toBe(204);
    }),
  );

  it.effect("hands a replica past the lag bound to the primary", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const error = yield* Effect.flip(
        serveWith(withHeartbeat(NOW - MAX_REPLICA_LAG_MS - 1), "replica"),
      );
      expect(error._tag).toBe("ReplicaBehind");
    }),
  );

  it.effect("hands a replica that never saw a heartbeat to the primary", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const error = yield* Effect.flip(serveWith(withHeartbeat(null), "replica"));
      expect(error._tag).toBe("ReplicaBehind");
    }),
  );

  // The channel may have been created after the replica's snapshot.
  it.effect("hands an unknown channel on a replica to the primary", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        serveWith(() => Effect.fail(new NotFound({ message: "Channel not found" })), "replica"),
      );
      expect(error._tag).toBe("ReplicaBehind");
    }),
  );

  it.effect("ignores the heartbeat on the primary", () =>
    Effect.gen(function* () {
      const response = yield* serveWith(withHeartbeat(null));
      expect(response.status).toBe(204);
    }),
  );
});

describe("no-update caching", () => {
  /** Serve a poll that finds nothing published; returns the cache keys written. */
  const pollNothingPublished = (runtimeVersion: string) =>
    Effect.gen(function* () {
      const stored: string[] = [];
      const request = manifestRequest(runtimeVersion);
      const response = yield* provideCloudflareRequestContext(
        serve(request, "proj-1").pipe(
          Effect.provideService(ManifestRepo, {
            resolveChannel: () => Effect.succeed(channel),
            resolveUpdates: () => Effect.succeed([]),
          } as unknown as ManifestRepository),
          Effect.provideService(ManifestCacheStorage, {
            match: () => Effect.succeed(null),
            put: (cacheKey) => Effect.sync(() => stored.push(cacheKey)),
          }),
          Effect.provideService(CryptoService, {} as never),
        ),
        env,
        ctx,
        request,
      );
      return { status: response.status, stored };
    });

  it.effect("caches the answer for a runtime version publish accepts", () =>
    Effect.gen(function* () {
      const { status, stored } = yield* pollNothingPublished("1.0.0");
      expect(status).toBe(204);
      expect(stored).toHaveLength(1);
    }),
  );

  // Nothing can be published for it, so a cache entry would only take space.
  it.effect("does not cache it for a runtime version publish refuses", () =>
    Effect.gen(function* () {
      const { status, stored } = yield* pollNothingPublished("x".repeat(300));
      expect(status).toBe(204);
      expect(stored).toStrictEqual([]);
    }),
  );
});

describe("manifest caching", () => {
  const CURRENT = "11111111-1111-4111-8111-111111111111";
  const OLDER = "22222222-2222-4222-8222-222222222222";

  const update = (id: string, rollout: number, metadata: Record<string, string> = {}) =>
    ({
      id,
      created_at: "2026-01-01T00:00:00.000Z",
      runtime_version: "1.0.0",
      metadata_json: JSON.stringify(metadata),
      rollout_percentage: rollout,
      is_rollback: 0,
      manifest_body: JSON.stringify({ id }),
      signature: null,
      certificate_chain: null,
    }) as unknown as UpdateRow;

  /** A manifest route over fixed candidates and one shared cache; counts candidate reads. */
  const makeRoute = (candidates: readonly UpdateRow[], filtersJson: string | null = null) => {
    const cache = new Map<string, Response>();
    const reads = { count: 0 };
    const poll = (headers: Record<string, string> = {}) => {
      const request = manifestRequest();
      Object.entries(headers).forEach(([name, value]) => {
        request.headers.set(name, value);
      });
      return provideCloudflareRequestContext(
        serve(request, "proj-1").pipe(
          Effect.provideService(ManifestRepo, {
            resolveChannel: () =>
              Effect.succeed({ ...channel, manifest_filters_json: filtersJson }),
            resolveUpdates: () =>
              Effect.sync(() => {
                reads.count += 1;
                return candidates;
              }),
          } as unknown as ManifestRepository),
          Effect.provideService(ManifestCacheStorage, {
            match: (cacheKey) => Effect.sync(() => cache.get(cacheKey)?.clone() ?? null),
            put: (cacheKey, response) => Effect.sync(() => cache.set(cacheKey, response)),
          }),
          Effect.provide(CryptoServiceLive),
        ),
        env,
        ctx,
        request,
      );
    };
    return { cache, poll, reads };
  };

  it.effect("fills the cache from an up-to-date device's poll", () =>
    Effect.gen(function* () {
      const { poll, reads } = makeRoute([update(CURRENT, 100)]);
      const upToDate = yield* poll({ "expo-current-update-id": CURRENT });
      expect(upToDate.status).toBe(204);

      const again = yield* poll({ "expo-current-update-id": CURRENT });
      expect(again.status).toBe(204);
      const behind = yield* poll({ "expo-current-update-id": OLDER });
      expect(behind.status).toBe(200);
      expect(yield* Effect.promise(async () => behind.text())).toContain(CURRENT);
      expect(reads.count).toBe(1);
    }),
  );

  it.effect.each([
    { rollouts: [100, 0], served: CURRENT },
    { rollouts: [0, 100], served: OLDER },
  ])("caches when the other candidate is reverted ($rollouts)", ({ rollouts, served }) =>
    Effect.gen(function* () {
      const [latest = 0, previous = 0] = rollouts;
      const { poll, reads } = makeRoute([update(CURRENT, latest), update(OLDER, previous)]);
      yield* poll();
      const second = yield* poll();
      expect(yield* Effect.promise(async () => second.text())).toContain(served);
      expect(reads.count).toBe(1);
    }),
  );

  it.effect("does not cache a pick that depends on the device's rollout bucket", () =>
    Effect.gen(function* () {
      const { cache, poll } = makeRoute([update(CURRENT, 50), update(OLDER, 100)]);
      yield* poll({ "eas-client-id": "client-a" });
      yield* poll({ "eas-client-id": "client-a", "expo-current-update-id": OLDER });
      expect(cache.size).toBe(0);
    }),
  );

  // The dropped 100% update must not vouch for the partial one behind it.
  it.effect("does not cache a partial update left after a filtered-out full one", () =>
    Effect.gen(function* () {
      const { cache, poll } = makeRoute(
        [update(CURRENT, 100, { cohort: "beta" }), update(OLDER, 99)],
        JSON.stringify({ cohort: "stable" }),
      );
      const response = yield* poll({ "eas-client-id": "client-a" });
      expect(yield* Effect.promise(async () => response.text())).toContain(OLDER);
      expect(cache.size).toBe(0);
    }),
  );

  it.effect("does not cache an answer narrowed by a device's failed updates", () =>
    Effect.gen(function* () {
      const { cache, poll } = makeRoute([update(CURRENT, 100), update(OLDER, 100)]);
      const response = yield* poll({ "expo-recent-failed-update-ids": `"${CURRENT}"` });
      expect(yield* Effect.promise(async () => response.text())).toContain(OLDER);
      expect(cache.size).toBe(0);
    }),
  );
});
