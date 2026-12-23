import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { BuildRuntime } from "../cloudflare/build-runtime";
import { CredentialArtifacts } from "../cloudflare/credential-artifacts";
import { WorkersCache } from "../cloudflare/workers-cache";
import { BundleRepo } from "../repositories/bundle";
import { purgeOrganizationStorage } from "./purge-organization-storage";

import type { BuildRuntimeService } from "../cloudflare/build-runtime";
import type { BundleRepository } from "../repositories/bundle";

const storage = {
  organizationId: "org-1",
  projectIds: ["proj-1", "proj-2"],
  credentialKeys: ["asc-api-keys/org-1/key.p8.enc"],
  credentialPrefixes: ["apple-push-keys/org-1/", "asc-api-keys/org-1/"],
};

/** An in-memory bucket that lists `pageSize` objects at a time. */
const makeBucket = (keys: readonly string[], pageSize = 2) => {
  const objects = new Set(keys);
  return {
    objects,
    port: {
      listObjects: ({ prefix }: { readonly prefix: string }) =>
        Effect.sync(() => {
          const matching = [...objects].filter((key) => key.startsWith(prefix));
          return {
            objects: matching.slice(0, pageSize).map((key) => ({ key, uploaded: new Date(0) })),
            truncated: matching.length > pageSize,
            cursor: undefined,
          };
        }),
      deleteObjects: ({ keys: doomed }: { readonly keys: readonly string[] }) =>
        Effect.sync(() => {
          for (const key of doomed) {
            objects.delete(key);
          }
        }),
    },
  };
};

const makeWorld = () => {
  const builds = makeBucket([
    "builds/org-1/proj-1/a.ipa",
    "builds/org-1/proj-1/b.ipa",
    "builds/org-1/proj-2/c.apk",
    "sourcemaps/org-1/proj-1/u.map",
    "builds/org-10/proj-9/kept.ipa",
  ]);
  const assets = makeBucket([
    "patches/proj-1/1.0.0/ios/a__b.bsdiff",
    "patches/proj-2/1.0.0/ios/a__b.bsdiff",
    "logos/proj-1",
    "logos/org/org-1",
    "logos/org/org-10",
    "assets/shared-hash",
  ]);
  const credentials = makeBucket([
    ...storage.credentialKeys,
    // Stored after the keys were read.
    "asc-api-keys/org-1/late.p8.enc",
    "asc-api-keys/org-10/kept.p8.enc",
  ]);
  const purgedTags: string[] = [];
  return { builds, assets, credentials, purgedTags };
};

const run = (
  world: ReturnType<typeof makeWorld>,
  overrides: {
    readonly builds?: Partial<BuildRuntimeService>;
    readonly deleteCredential?: () => Effect.Effect<void>;
  } = {},
) =>
  purgeOrganizationStorage(storage).pipe(
    Effect.provideService(BuildRuntime, {
      ...world.builds.port,
      ...overrides.builds,
    } as unknown as BuildRuntimeService),
    Effect.provideService(BundleRepo, world.assets.port as unknown as BundleRepository),
    Effect.provideService(CredentialArtifacts, {
      get: () => Effect.die("not used"),
      put: () => Effect.die("not used"),
      ...world.credentials.port,
      delete:
        overrides.deleteCredential ??
        ((key) => world.credentials.port.deleteObjects({ keys: [key] })),
    }),
    Effect.provideService(WorkersCache, {
      purgeTags: (tags) =>
        Effect.sync(() => {
          world.purgedTags.push(...tags);
        }),
    }),
  );

describe(purgeOrganizationStorage, () => {
  it.effect("deletes what the organization owns and nothing else", () =>
    Effect.gen(function* () {
      const world = makeWorld();

      const remaining = yield* run(world);

      expect(remaining).toStrictEqual([]);
      expect([...world.builds.objects]).toStrictEqual(["builds/org-10/proj-9/kept.ipa"]);
      expect([...world.assets.objects]).toStrictEqual(["logos/org/org-10", "assets/shared-hash"]);
      expect([...world.credentials.objects]).toStrictEqual(["asc-api-keys/org-10/kept.p8.enc"]);
      expect(world.purgedTags).toStrictEqual(["project:proj-1", "project:proj-2"]);
    }),
  );

  it.effect("carries on past a failure and returns what is left", () =>
    Effect.gen(function* () {
      const world = makeWorld();

      const remaining = yield* run(world, {
        deleteCredential: () => Effect.die(new Error("bucket down")),
      });

      expect(remaining).toStrictEqual(["asc-api-keys/org-1/key.p8.enc"]);
      expect([...world.builds.objects]).toStrictEqual(["builds/org-10/proj-9/kept.ipa"]);
    }),
  );

  // The Worker is stopped 30 seconds after the response and could not log then.
  it.effect("stops in time to report a purge that does not finish", () =>
    Effect.gen(function* () {
      const world = makeWorld();
      const fiber = yield* Effect.forkChild(
        run(world, { builds: { listObjects: () => Effect.never } }),
      );

      yield* TestClock.adjust("25 seconds");

      expect(yield* Fiber.join(fiber)).toStrictEqual(["sourcemaps/org-1/", "builds/org-1/"]);
      expect([...world.credentials.objects]).toStrictEqual(["asc-api-keys/org-10/kept.p8.enc"]);
    }),
  );
});
