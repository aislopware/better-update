import { Effect } from "effect";

import { BuildRuntime } from "../cloudflare/build-runtime";
import { BundleRepo } from "../repositories/bundle";

// What a project keeps in object storage. The rows that name these objects go
// away with the project and no GC can rediscover the objects afterwards, so
// every path that deletes projects clears them here.

/** A project logo sits in the assets bucket under one fixed key. */
export const projectLogoKey = (projectId: string): string => `logos/${projectId}`;

/** bsdiff patches (assets bucket) carry no row at all; only this prefix finds them. */
export const projectPatchPrefix = (projectId: string): string => `patches/${projectId}/`;

interface ObjectStore {
  readonly listObjects: (params: { readonly prefix: string }) => Effect.Effect<{
    readonly objects: readonly { readonly key: string }[];
    readonly truncated: boolean;
  }>;
  readonly deleteObjects: (params: { readonly keys: readonly string[] }) => Effect.Effect<void>;
}

/**
 * Delete every object under one prefix. A delete invalidates the list cursor,
 * so each round lists from the start again until a page comes back complete.
 */
export const purgePrefix = (store: ObjectStore, prefix: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const listed = yield* store.listObjects({ prefix });
    yield* store.deleteObjects({ keys: listed.objects.map((object) => object.key) });
    if (listed.truncated) {
      yield* purgePrefix(store, prefix);
    }
  });

/** Build artifacts, debug symbols, sourcemaps, patches and the logo of one project. */
export const purgeProjectStorage = (params: {
  readonly organizationId: string;
  readonly projectId: string;
}) =>
  Effect.gen(function* () {
    const builds = yield* BuildRuntime;
    const assets = yield* BundleRepo;
    yield* purgePrefix(builds, `builds/${params.organizationId}/${params.projectId}/`);
    yield* purgePrefix(builds, `sourcemaps/${params.organizationId}/${params.projectId}/`);
    yield* purgePrefix(assets, projectPatchPrefix(params.projectId));
    yield* assets.deleteObjects({ keys: [projectLogoKey(params.projectId)] });
  });
