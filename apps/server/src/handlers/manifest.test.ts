import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { provideCloudflareRequestContext } from "../cloudflare/context";
import { ManifestCacheStorage } from "../cloudflare/manifest-cache-storage";
import { CryptoService } from "../domain/crypto-service";
import { MAX_REPLICA_LAG_MS } from "../domain/replica-freshness";
import { NotFound } from "../errors";
import { ManifestRepo } from "../repositories/manifest";
import { ProjectProtocolMetadataRepo } from "../repositories/project-protocol-metadata";
import { MANIFEST_DEADLINE_MS, ReplicaBehind, serve, serveReplicaFirst } from "./manifest";

import type { ChannelRow, ManifestRepository } from "../repositories/manifest";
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
      Effect.provideService(ProjectProtocolMetadataRepo, {} as never),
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
          Effect.provideService(ProjectProtocolMetadataRepo, {} as never),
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
