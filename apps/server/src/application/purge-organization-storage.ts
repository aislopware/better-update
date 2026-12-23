import { Effect } from "effect";
import { chunk } from "es-toolkit";

import { BuildRuntime } from "../cloudflare/build-runtime";
import { CredentialArtifacts } from "../cloudflare/credential-artifacts";
import { PURGE_REPEAT_AFTER_MS, WorkersCache } from "../cloudflare/workers-cache";
import { projectCacheTag } from "../domain/cache-tags";
import { BundleRepo } from "../repositories/bundle";
import { projectLogoKey, projectPatchPrefix, purgePrefix } from "./purge-project-storage";

/** What an organization's rows named in object storage, read before they were deleted. */
export interface OrganizationStorage {
  readonly organizationId: string;
  readonly projectIds: readonly string[];
  readonly credentialKeys: readonly string[];
  /** Where its credential files are, for one stored after `credentialKeys` was read. */
  readonly credentialPrefixes: readonly string[];
}

// A Worker is stopped 30 seconds after its response, with no chance to log. The
// purge stops itself first, so it can still say what it left behind.
const PURGE_BUDGET = "25 seconds";

// Workers allow six open connections at once; leave room for the cache purge.
const PURGE_CONCURRENCY = 4;

// Cloudflare accepts this many tags in one purge.
const TAGS_PER_PURGE = 100;

/** Every key and prefix the organization owns, credentials first, builds (the slowest) last. */
export const organizationStoragePaths = (storage: OrganizationStorage): readonly string[] => [
  ...storage.credentialKeys,
  ...storage.credentialPrefixes,
  `logos/org/${storage.organizationId}`,
  ...storage.projectIds.map(projectLogoKey),
  ...storage.projectIds.map(projectPatchPrefix),
  `sourcemaps/${storage.organizationId}/`,
  `builds/${storage.organizationId}/`,
];

/**
 * Delete what a deleted organization left in object storage and in Workers
 * Cache. Best effort: one failure never stops the rest. Returns the keys and
 * prefixes (they end in `/`) that may still hold objects, for the caller to log,
 * because after this nothing knows them.
 */
export const purgeOrganizationStorage = (
  storage: OrganizationStorage,
): Effect.Effect<
  readonly string[],
  never,
  BuildRuntime | BundleRepo | CredentialArtifacts | WorkersCache
> =>
  Effect.gen(function* () {
    const builds = yield* BuildRuntime;
    const assets = yield* BundleRepo;
    const credentials = yield* CredentialArtifacts;
    const workersCache = yield* WorkersCache;

    yield* Effect.forEach(
      chunk(storage.projectIds.map(projectCacheTag), TAGS_PER_PURGE),
      (tags) => workersCache.purgeTags(tags, { repeatAfterMs: PURGE_REPEAT_AFTER_MS }),
      { discard: true },
    );

    const credentialKeys = new Set(storage.credentialKeys);
    const credentialPrefixes = new Set(storage.credentialPrefixes);
    const purgePath = (path: string): Effect.Effect<void> => {
      if (credentialKeys.has(path)) {
        return credentials.delete(path);
      }
      if (credentialPrefixes.has(path)) {
        return purgePrefix(credentials, path);
      }
      if (path.startsWith("builds/") || path.startsWith("sourcemaps/")) {
        return purgePrefix(builds, path);
      }
      return path.endsWith("/")
        ? purgePrefix(assets, path)
        : assets.deleteObjects({ keys: [path] });
    };

    const paths = organizationStoragePaths(storage);
    const purged = new Set<string>();
    yield* Effect.forEach(
      paths,
      (path) =>
        purgePath(path).pipe(
          Effect.andThen(Effect.sync(() => purged.add(path))),
          Effect.catchCause(() => Effect.void),
        ),
      { concurrency: PURGE_CONCURRENCY, discard: true },
    ).pipe(Effect.timeoutOption(PURGE_BUDGET));

    return paths.filter((path) => !purged.has(path));
  });
