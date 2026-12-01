import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { provideCloudflareRequestContext } from "../cloudflare/context";
import { ManifestCacheStorage } from "../cloudflare/manifest-cache-storage";
import { CryptoService } from "../domain/crypto-service";
import { NotFound } from "../errors";
import { ManifestRepo } from "../repositories/manifest";
import { ProjectProtocolMetadataRepo } from "../repositories/project-protocol-metadata";
import { MANIFEST_DEADLINE_MS, serve } from "./manifest";

import type { ManifestRepository } from "../repositories/manifest";

const env = {
  DB: { withSession: () => ({}) },
  ASSET_CDN_URL: "https://assets.example.com",
  PUBLIC_API_URL: "https://updates.example.com",
} as unknown as Env;
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

const manifestRequest = () =>
  new Request("https://updates.example.com/manifest/proj-1", {
    headers: {
      "expo-protocol-version": "1",
      "expo-platform": "ios",
      "expo-runtime-version": "1.0.0",
      "expo-channel-name": "production",
      accept: "multipart/mixed",
    },
  });

/** Run `serve` against a repo whose channel lookup behaves as given; nothing else is reached. */
const serveWith = (resolveChannel: ManifestRepository["resolveChannel"]) => {
  const request = manifestRequest();
  return provideCloudflareRequestContext(
    serve(request, "proj-1").pipe(
      Effect.provideService(ManifestRepo, { resolveChannel } as unknown as ManifestRepository),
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
      const fiber = yield* Effect.forkChild(serveWith(() => Effect.never));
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
      const fiber = yield* Effect.forkChild(serveWith(slowNotFound));
      yield* TestClock.adjust(MANIFEST_DEADLINE_MS);
      expect((yield* Fiber.join(fiber)).status).toBe(404);
    }),
  );
});
