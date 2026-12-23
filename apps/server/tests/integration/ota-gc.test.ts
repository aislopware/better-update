/* eslint-disable no-await-in-loop -- fixture rows are seeded serially: foreign keys (branch → channel → update → asset link) and the keep-set ordering the assertions rely on both depend on insert order. */
import { DEFAULT_PATCH_BASE_WINDOW, patchR2Key } from "@better-update/expo-protocol";
import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";

import { reapProjects } from "../../src/application/ota-reaper";
import { sweepUnlinkedAssets } from "../../src/application/update-storage";
import { computeCutoff, GC_BATCH_SIZE } from "../../src/domain/gc-utils";
import { BuildStorageRepoLive } from "../../src/repositories/build-storage";
import { BundleRepoLive } from "../../src/repositories/bundle";
import { ChannelRepoLive } from "../../src/repositories/channels";
import { DebugArtifactRepoLive } from "../../src/repositories/debug-artifacts";
import { ProjectRepoLive } from "../../src/repositories/projects";
import { UpdateRepo, UpdateRepoLive } from "../../src/repositories/updates";
import { runWithLayerAndEnv } from "../helpers/runtime";

import type { UpdateRepository } from "../../src/repositories/updates";

// Integration tests for the OTA retention reaper against the real local D1 + R2
// bindings (@cloudflare/vitest-plugin — no wrangler, no startWorker).
//
// Drives the application/ota-reaper program directly with explicit cutoffs (the
// handler only wraps it with env-var parsing + ServerInfrastructureLayer). It
// verifies the HARD safety invariant end to end: reap an old, unreferenced
// update group + its now-unshared asset + an orphaned patch blob, while keeping
// every channel-current / embedded / in-flight-rollout update, every shared
// asset, and every live/within-TTL patch.

const ReaperLayer = Layer.mergeAll(
  ProjectRepoLive,
  ChannelRepoLive,
  UpdateRepoLive,
  BundleRepoLive,
  DebugArtifactRepoLive,
  BuildStorageRepoLive,
);

const run = async <Ret, Err>(
  effect: Effect.Effect<Ret, Err, Layer.Success<typeof ReaperLayer>>,
  testEnv: Env = env,
) => runWithLayerAndEnv(effect.pipe(Effect.provide(ReaperLayer)), Layer.empty, testEnv);

// The real update repo with some of its methods replaced.
const overrideUpdateRepo = (
  override: (repo: UpdateRepository) => Partial<UpdateRepository>,
): Layer.Layer<UpdateRepo> =>
  Layer.effect(
    UpdateRepo,
    UpdateRepo.pipe(Effect.map((repo) => ({ ...repo, ...override(repo) }))),
  ).pipe(Layer.provide(UpdateRepoLive));

// `env` whose D1 session counts its round trips: one per statement, one per batch.
const countingEnv = () => {
  const queries = { total: 0 };
  const DB = new Proxy(env.DB, {
    get: (database, databaseKey) =>
      databaseKey === "withSession"
        ? (constraint?: D1SessionBookmark) => {
            const session = database.withSession(constraint);
            // A batch prepares its statements too, so take those back off.
            return {
              prepare: (sql: string) => {
                queries.total += 1;
                return session.prepare(sql);
              },
              batch: async (statements: D1PreparedStatement[]) => {
                queries.total += 1 - statements.length;
                return session.batch(statements);
              },
              getBookmark: () => session.getBookmark(),
            };
          }
        : Reflect.get(database, databaseKey),
  });
  return { queries, testEnv: { ...env, DB } };
};

const survivingIds = async (branchId: string) => {
  const { results } = await env.DB.prepare(`SELECT "id" FROM "updates" WHERE "branch_id" = ?`)
    .bind(branchId)
    .all<{ id: string }>();
  return new Set(results.map((row) => row.id));
};

// One of the two reaps alone: nothing is older than the other one's cutoff.
const reapUpdates = (params: { readonly cutoff: string }) =>
  reapProjects({ ...params, patchCutoff: NOTHING_CUTOFF });
const reapPatches = (params: { readonly patchCutoff: string }) =>
  reapProjects({ ...params, cutoff: NOTHING_CUTOFF });

// The daily run up to the patch sweep: assets are collected after the updates.
const reapUpdatesAndAssets = () =>
  reapUpdates({ cutoff: UPDATE_CUTOFF }).pipe(
    Effect.flatMap((updates) =>
      sweepUnlinkedAssets.pipe(Effect.map((assetsDeleted) => ({ ...updates, assetsDeleted }))),
    ),
  );

// Far past / future so the retention windows are unambiguous.
const OLD = "2020-01-01T00:00:00.000Z";
const RECENT = "2099-01-01T00:00:00.000Z";
const NOTHING_CUTOFF = "1970-01-01T00:00:00.000Z";
const UPDATE_CUTOFF = computeCutoff(90);
const PATCH_CUTOFF = computeCutoff(30);
// Mirrors IN_CHUNK in repositories/update-reaper-sql.ts: a reap of MORE than
// this many updates proves the id-list chunking spanned multiple statements
// without tripping D1's 100-bound-parameter ceiling.
const IN_CHUNK_THRESHOLD = 80;

const embeddedColumn = (isEmbedded: boolean | "retired" | undefined) => {
  if (isEmbedded === "retired") {
    return 2;
  }
  return isEmbedded ? 1 : 0;
};

const insertUpdate = async (params: {
  readonly id: string;
  readonly branchId: string;
  readonly groupId: string;
  readonly runtimeVersion: string;
  readonly platform: string;
  readonly createdAt: string;
  readonly rolloutPercentage?: number;
  // "retired": a baseline a newer binary's baseline replaced (is_embedded = 2).
  readonly isEmbedded?: boolean | "retired";
  readonly isRollback?: boolean;
}) =>
  env.DB.prepare(
    `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "rollout_percentage", "is_rollback", "is_embedded", "created_at") VALUES (?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?)`,
  )
    .bind(
      params.id,
      params.branchId,
      params.runtimeVersion,
      params.platform,
      `update ${params.id}`,
      params.groupId,
      params.rolloutPercentage ?? 100,
      params.isRollback ? 1 : 0,
      embeddedColumn(params.isEmbedded),
      params.createdAt,
    )
    .run();

const insertAsset = async (hash: string) =>
  env.DB.prepare(
    `INSERT OR IGNORE INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at") VALUES (?, 'application/javascript', 'js', 2048, ?, '2020-01-01T00:00:00.000Z')`,
  )
    .bind(hash, `assets/${hash}`)
    .run();

const linkAsset = async (updateId: string, hash: string, isLaunch: boolean) =>
  env.DB.prepare(
    `INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch") VALUES (?, ?, ?, ?)`,
  )
    .bind(updateId, `key-${hash}`, hash, isLaunch ? 1 : 0)
    .run();

describe("OTA reaper (real D1 + R2)", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-gc-${suffix}`;
  const branchChannel = `branch-chan-${suffix}`;
  const branchRolloutOld = `branch-ro-${suffix}`;
  const branchRolloutNew = `branch-rn-${suffix}`;
  const branchUnref = `branch-unref-${suffix}`;
  const rv = "30.0.0";

  // ids lowercased on disk in patch keys.
  const uOldUnref = `1111aaaa-0000-0000-0000-${suffix}00000000`;
  const uRecent = `2222aaaa-0000-0000-0000-${suffix}00000000`;
  const uCurrent = `3333aaaa-0000-0000-0000-${suffix}00000000`;
  const uEmbedded = `4444aaaa-0000-0000-0000-${suffix}00000000`;
  const uRolloutPrev = `5555aaaa-0000-0000-0000-${suffix}00000000`;
  const uRolloutNew = `6666aaaa-0000-0000-0000-${suffix}00000000`;
  const uRetiredBaseline = `7777aaaa-0000-0000-0000-${suffix}00000000`;

  // launch asset of uOldUnref only
  const hashA = `hasha-${suffix}`;
  // shared between uOldUnref and uRecent
  const hashS = `hashs-${suffix}`;
  const hashEmbedded = `hashe-${suffix}`;

  const orphanPatchKey = patchR2Key({
    projectId,
    runtimeVersion: rv,
    platform: "ios",
    fromUpdateId: uEmbedded,
    toUpdateId: uOldUnref,
  });
  const livePatchKey = patchR2Key({
    projectId,
    runtimeVersion: rv,
    platform: "ios",
    fromUpdateId: uEmbedded,
    toUpdateId: uCurrent,
  });
  // A patch whose `to` (uOldUnref) is reaped. Created fresh inside the TTL test
  // (after the RECENT sweep) so the within-TTL guard can be asserted in isolation.
  const ttlGuardedPatchKey = patchR2Key({
    projectId,
    runtimeVersion: rv,
    platform: "android",
    fromUpdateId: uEmbedded,
    toUpdateId: uOldUnref,
  });

  beforeAll(async () => {
    await env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'GC Org', ?, '2020-01-01')`,
    )
      .bind(`org-gc-${suffix}`, `gc-org-${suffix}`)
      .run();
    await env.DB.prepare(
      `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'GC Project', ?, '2020-01-01T00:00:00.000Z')`,
    )
      .bind(projectId, `org-gc-${suffix}`, `gc-app-${suffix}`)
      .run();

    for (const [id, name] of [
      [branchChannel, "main"],
      [branchRolloutOld, "rollout-old"],
      [branchRolloutNew, "rollout-new"],
      [branchUnref, "unref"],
    ] as const) {
      await env.DB.prepare(
        `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, ?, '2020-01-01T00:00:00.000Z')`,
      )
        .bind(id, projectId, name)
        .run();
    }

    // Channel currently serves branchChannel and is gradually rolling out to
    // branchRolloutNew (reachable via branch_mapping_json).
    const branchMapping = JSON.stringify({
      data: [
        { branchId: branchRolloutNew, branchMappingLogic: "hash_lt(mappingId, 0.50)" },
        { branchId: branchRolloutOld, branchMappingLogic: "true" },
      ],
      salt: "s",
    });
    await env.DB.prepare(
      `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "branch_mapping_json", "is_paused", "created_at") VALUES (?, ?, 'production', ?, ?, 0, '2020-01-01T00:00:00.000Z')`,
    )
      .bind(`chan-prod-${suffix}`, projectId, branchChannel, branchMapping)
      .run();

    await insertAsset(hashA);
    await insertAsset(hashS);
    await insertAsset(hashEmbedded);

    // uOldUnref: old, on unref branch, NOT newest (shadowed by uRecent),
    // references launch hashA + shared hashS.
    await insertUpdate({
      id: uOldUnref,
      branchId: branchUnref,
      groupId: `grp-oldunref-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: OLD,
    });
    await linkAsset(uOldUnref, hashA, true);
    await linkAsset(uOldUnref, hashS, false);

    // Filler updates so uOldUnref falls OUTSIDE the recent patch-base window
    // (PATCH_BASE_PROTECT_LIMIT). Without these, every launch-asset update ranks
    // in the top-N per tuple and is protected as a current base (clause 5), so
    // uOldUnref would never be reapable. These shield it (clause 2) AND push it
    // out of the base window so it becomes eligible.
    for (let index = 0; index < 12; index += 1) {
      const fillerId = `f${index}-filler-${suffix}`;
      const fillerHash = `hashf${index}-${suffix}`;
      await insertAsset(fillerHash);
      await insertUpdate({
        id: fillerId,
        branchId: branchUnref,
        groupId: `grp-filler-${index}-${suffix}`,
        runtimeVersion: rv,
        platform: "ios",
        createdAt: `2021-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
      });
      await linkAsset(fillerId, fillerHash, true);
    }

    // uRetiredBaseline: an old binary's replaced baseline on the unref branch.
    // Not the current baseline, so it is reaped like an update (uRecent shields it).
    await insertUpdate({
      id: uRetiredBaseline,
      branchId: branchUnref,
      groupId: `grp-retired-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: OLD,
      isEmbedded: "retired",
    });
    await insertAsset(`hashrb-${suffix}`);
    await linkAsset(uRetiredBaseline, `hashrb-${suffix}`, true);

    // uRecent: newest on unref branch (shields uOldUnref), references shared hashS.
    await insertUpdate({
      id: uRecent,
      branchId: branchUnref,
      groupId: `grp-recent-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: RECENT,
    });
    await linkAsset(uRecent, hashS, true);

    // uCurrent: channel-current newest on branchChannel (keep).
    await insertUpdate({
      id: uCurrent,
      branchId: branchChannel,
      groupId: `grp-current-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: OLD,
    });
    await insertAsset(`hashc-${suffix}`);
    await linkAsset(uCurrent, `hashc-${suffix}`, true);

    // uEmbedded: embedded baseline (keep).
    await insertUpdate({
      id: uEmbedded,
      branchId: branchChannel,
      groupId: `grp-embedded-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: OLD,
      isEmbedded: true,
    });
    await linkAsset(uEmbedded, hashEmbedded, true);

    // In-flight rollout on branchRolloutNew: prev (=100) + new (50, in flight).
    await insertUpdate({
      id: uRolloutPrev,
      branchId: branchRolloutNew,
      groupId: `grp-roprev-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: OLD,
      rolloutPercentage: 100,
    });
    await insertAsset(`hashrp-${suffix}`);
    await linkAsset(uRolloutPrev, `hashrp-${suffix}`, true);
    await insertUpdate({
      id: uRolloutNew,
      branchId: branchRolloutNew,
      groupId: `grp-ronew-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: RECENT,
      rolloutPercentage: 50,
    });
    await insertAsset(`hashrn-${suffix}`);
    await linkAsset(uRolloutNew, `hashrn-${suffix}`, true);

    // R2: the two unshared/shared assets + three patch blobs.
    await env.ASSETS_BUCKET.put(`assets/${hashA}`, new Uint8Array([1]));
    await env.ASSETS_BUCKET.put(`assets/${hashS}`, new Uint8Array([2]));
    await env.ASSETS_BUCKET.put(orphanPatchKey, new Uint8Array([3]));
    await env.ASSETS_BUCKET.put(livePatchKey, new Uint8Array([4]));
    // The within-TTL guard patch is created inside its own test (after the
    // first RECENT sweep), since with patchCutoff=RECENT it would be reaped.
  });

  it("reaps the old unreferenced group + its now-unshared asset + orphaned patch", async () => {
    const result = await run(
      Effect.gen(function* () {
        // In one run: the patch sweep has to see what the update reap deleted.
        const updates = yield* reapProjects({ cutoff: UPDATE_CUTOFF, patchCutoff: RECENT });
        yield* sweepUnlinkedAssets;
        return { updates };
      }),
    );

    expect(result.updates.updatesDeleted).toBeGreaterThanOrEqual(1);

    // uOldUnref gone from updates + update_assets.
    const oldRow = await env.DB.prepare(`SELECT "id" FROM "updates" WHERE "id" = ?`)
      .bind(uOldUnref)
      .first();
    expect(oldRow).toBeNull();
    const oldAssets = await env.DB.prepare(
      `SELECT COUNT(*) AS total FROM "update_assets" WHERE "update_id" = ?`,
    )
      .bind(uOldUnref)
      .first<{ total: number }>();
    expect(oldAssets?.total).toBe(0);

    // A retired baseline is reapable; only the current one is kept.
    const retiredRow = await env.DB.prepare(`SELECT "id" FROM "updates" WHERE "id" = ?`)
      .bind(uRetiredBaseline)
      .first();
    expect(retiredRow).toBeNull();

    // assets/{hashA} deleted from R2 AND its assets row gone (now-unshared).
    await expect(env.ASSETS_BUCKET.get(`assets/${hashA}`)).resolves.toBeNull();
    const assetRow = await env.DB.prepare(`SELECT "hash" FROM "assets" WHERE "hash" = ?`)
      .bind(hashA)
      .first();
    expect(assetRow).toBeNull();

    // The orphaned patch (its `to` reaped) is gone (patchCutoff=RECENT => beyond TTL).
    await expect(env.ASSETS_BUCKET.get(orphanPatchKey)).resolves.toBeNull();
  });

  it("keeps channel-current, embedded, and in-flight-rollout updates", async () => {
    for (const id of [uCurrent, uEmbedded, uRolloutPrev, uRolloutNew, uRecent]) {
      const row = await env.DB.prepare(`SELECT "id" FROM "updates" WHERE "id" = ?`)
        .bind(id)
        .first();
      expect(row, `${id} should survive`).not.toBeNull();
    }
  });

  it("keeps a shared asset still referenced by a surviving update", async () => {
    // uRecent survives and references hashS, so it is never orphaned.
    await expect(env.ASSETS_BUCKET.get(`assets/${hashS}`)).resolves.not.toBeNull();
    const row = await env.DB.prepare(`SELECT "hash" FROM "assets" WHERE "hash" = ?`)
      .bind(hashS)
      .first();
    expect(row).not.toBeNull();
  });

  it("keeps a live patch whose from/to both survive within the base window", async () => {
    // from=uEmbedded (valid base), to=uCurrent (surviving). Even with
    // patchCutoff=RECENT (everything beyond TTL), both ids reachable => KEEP.
    await expect(env.ASSETS_BUCKET.get(livePatchKey)).resolves.not.toBeNull();
    // The embedded base bundle is untouched.
    await expect(
      env.DB.prepare(`SELECT "hash" FROM "assets" WHERE "hash" = ?`).bind(hashEmbedded).first(),
    ).resolves.not.toBeNull();
  });

  it("keeps a within-TTL patch whose `to` was reaped (TTL guard)", async () => {
    // ttlGuardedPatchKey.to == uOldUnref (already reaped). Write it fresh: with
    // patchCutoff in the past (30 days) this just-uploaded blob is within the
    // window, so the TTL gate keeps it despite the unreachable `to`.
    await env.ASSETS_BUCKET.put(ttlGuardedPatchKey, new Uint8Array([5]));
    const kept = await run(reapPatches({ patchCutoff: PATCH_CUTOFF }));
    expect(kept.patchesDeleted).toBe(0);
    await expect(env.ASSETS_BUCKET.get(ttlGuardedPatchKey)).resolves.not.toBeNull();
  });

  it("is idempotent: a second run deletes nothing new", async () => {
    const second = await run(
      Effect.gen(function* () {
        const updates = yield* reapUpdatesAndAssets();
        const patches = yield* reapPatches({ patchCutoff: PATCH_CUTOFF });
        return { updates, patches };
      }),
    );
    expect(second.updates.updatesDeleted).toBe(0);
    expect(second.updates.assetsDeleted).toBe(0);
    expect(second.patches.patchesDeleted).toBe(0);
  });
});

const insertOrg = async (id: string, slug: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Org', ?, '2020-01-01')`,
  )
    .bind(id, slug)
    .run();

const insertProject = async (id: string, orgId: string, slug: string) =>
  env.DB.prepare(
    `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Project', ?, '2020-01-01T00:00:00.000Z')`,
  )
    .bind(id, orgId, slug)
    .run();

const insertBranch = async (id: string, projectId: string, name: string) =>
  env.DB.prepare(
    `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, ?, '2020-01-01T00:00:00.000Z')`,
  )
    .bind(id, projectId, name)
    .run();

const insertChannel = async (
  id: string,
  projectId: string,
  branchId: string,
  name = "production",
) =>
  env.DB.prepare(
    `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "branch_mapping_json", "is_paused", "created_at") VALUES (?, ?, ?, ?, NULL, 0, '2020-01-01T00:00:00.000Z')`,
  )
    .bind(id, projectId, name, branchId)
    .run();

// P0 regression: the manifest serving layer resolves over a LIMIT-2 window
// (latest + previous) and can serve the SECOND-newest as the rollout fallback
// (evaluateFallback returns `previous` directly when there is no easClientId or
// the device is not in the latest's partial bucket). When BOTH latest and
// previous are partial rollouts, the OLD keep clauses (newest-per-tuple +
// newest-100% only) did NOT protect the previous — so a partial previous beyond
// the cutoff was wrongly reapable while still served. The fix protects the
// newest TWO per tuple (findServableUpdateIdsForBranches, rn<=2).
describe("OTA reaper: double-partial rollout fallback survives (P0)", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-dp-${suffix}`;
  const branchId = `branch-dp-${suffix}`;
  const rv = "40.0.0";
  // previous: partial, OLD (beyond cutoff). latest: partial, also OLD but
  // strictly-newer id/time so it shadows previous as "newest".
  const uPrevPartial = `aaaa1111-0000-0000-0000-${suffix}00000000`;
  const uLatestPartial = `bbbb2222-0000-0000-0000-${suffix}00000000`;

  beforeAll(async () => {
    await insertOrg(`org-dp-${suffix}`, `dp-org-${suffix}`);
    await insertProject(projectId, `org-dp-${suffix}`, `dp-app-${suffix}`);
    await insertBranch(branchId, projectId, "main");
    await insertChannel(`chan-dp-${suffix}`, projectId, branchId);

    await insertAsset(`hashdp-prev-${suffix}`);
    await insertAsset(`hashdp-latest-${suffix}`);
    // previous partial rollout (50%), beyond cutoff.
    await insertUpdate({
      id: uPrevPartial,
      branchId,
      groupId: `grp-dp-prev-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: "2020-01-01T00:00:00.000Z",
      rolloutPercentage: 50,
    });
    await linkAsset(uPrevPartial, `hashdp-prev-${suffix}`, true);
    // latest partial rollout (50%), also beyond cutoff but newer => shadows prev.
    await insertUpdate({
      id: uLatestPartial,
      branchId,
      groupId: `grp-dp-latest-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: "2020-02-01T00:00:00.000Z",
      rolloutPercentage: 50,
    });
    await linkAsset(uLatestPartial, `hashdp-latest-${suffix}`, true);
  });

  it("keeps the partial previous served as the rollout fallback", async () => {
    await run(reapUpdates({ cutoff: computeCutoff(90) }));

    const prev = await env.DB.prepare(`SELECT "id" FROM "updates" WHERE "id" = ?`)
      .bind(uPrevPartial)
      .first();
    expect(prev, "partial previous is the LIMIT-2 fallback and must survive").not.toBeNull();
    const latest = await env.DB.prepare(`SELECT "id" FROM "updates" WHERE "id" = ?`)
      .bind(uLatestPartial)
      .first();
    expect(latest, "partial latest (newest per tuple) always survives").not.toBeNull();
  });
});

// P3 regression: a content-addressed asset shared by two reapable updates that
// are both deleted this run must be collected (its last referrer is gone), while
// an asset also referenced by a surviving update must be kept. The sweep decides
// from the rows left after the reap.
describe("OTA reaper: global shared-asset reconciliation (P3)", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-sa-${suffix}`;
  const branchId = `branch-sa-${suffix}`;
  const rv = "50.0.0";
  // Two old reapable groups + a newest survivor (shields them as not-newest).
  const uOldA = `cccc1111-0000-0000-0000-${suffix}00000000`;
  const uOldB = `dddd2222-0000-0000-0000-${suffix}00000000`;
  const uNewest = `eeee3333-0000-0000-0000-${suffix}00000000`;
  // only uOldA + uOldB
  const sharedReaped = `hash-shared-reaped-${suffix}`;
  // uOldA + uNewest
  const sharedSurvives = `hash-shared-survives-${suffix}`;

  beforeAll(async () => {
    await insertOrg(`org-sa-${suffix}`, `sa-org-${suffix}`);
    await insertProject(projectId, `org-sa-${suffix}`, `sa-app-${suffix}`);
    await insertBranch(branchId, projectId, "main");
    await insertChannel(`chan-sa-${suffix}`, projectId, branchId);

    await insertAsset(sharedReaped);
    await insertAsset(sharedSurvives);
    await env.ASSETS_BUCKET.put(`assets/${sharedReaped}`, new Uint8Array([1]));
    await env.ASSETS_BUCKET.put(`assets/${sharedSurvives}`, new Uint8Array([2]));

    // uOldA: references both the reaped-shared and the survives-shared asset.
    await insertUpdate({
      id: uOldA,
      branchId,
      groupId: `grp-sa-a-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: "2020-01-01T00:00:00.000Z",
    });
    await linkAsset(uOldA, sharedReaped, true);
    await linkAsset(uOldA, sharedSurvives, false);
    // uOldB: references the reaped-shared asset only.
    await insertUpdate({
      id: uOldB,
      branchId,
      groupId: `grp-sa-b-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: "2020-01-02T00:00:00.000Z",
    });
    await linkAsset(uOldB, sharedReaped, true);

    // Filler launch-asset updates (newer than uOldA/uOldB) so the two fall
    // OUTSIDE the recent patch-base window (PATCH_BASE_PROTECT_LIMIT) and are
    // therefore reapable; without these every launch-asset update ranks in the
    // top-N base set per tuple and is protected as a current base (clause 5).
    for (let index = 0; index < 12; index += 1) {
      const fillerId = `sa-filler-${index}-${suffix}`;
      const fillerHash = `hashsa-f${index}-${suffix}`;
      await insertAsset(fillerHash);
      await insertUpdate({
        id: fillerId,
        branchId,
        groupId: `grp-sa-filler-${index}-${suffix}`,
        runtimeVersion: rv,
        platform: "ios",
        createdAt: `2021-02-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
      });
      await linkAsset(fillerId, fillerHash, true);
    }

    // uNewest: survivor (newest per tuple) that also references survives-shared.
    await insertUpdate({
      id: uNewest,
      branchId,
      groupId: `grp-sa-new-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: "2099-01-01T00:00:00.000Z",
    });
    await linkAsset(uNewest, sharedSurvives, true);
    await insertAsset(`hashsa-new-${suffix}`);
    await linkAsset(uNewest, `hashsa-new-${suffix}`, false);
  });

  it("collects an asset whose every referrer is reaped, keeps one still referenced", async () => {
    const result = await run(reapUpdatesAndAssets());
    expect(result.updatesDeleted).toBeGreaterThanOrEqual(2);

    // sharedReaped: both referrers (uOldA, uOldB) reaped => collected.
    await expect(env.ASSETS_BUCKET.get(`assets/${sharedReaped}`)).resolves.toBeNull();
    const reapedRow = await env.DB.prepare(`SELECT "hash" FROM "assets" WHERE "hash" = ?`)
      .bind(sharedReaped)
      .first();
    expect(reapedRow, "asset with no surviving referrer must be collected").toBeNull();

    // sharedSurvives: still referenced by uNewest => kept.
    await expect(env.ASSETS_BUCKET.get(`assets/${sharedSurvives}`)).resolves.not.toBeNull();
    const survivesRow = await env.DB.prepare(`SELECT "hash" FROM "assets" WHERE "hash" = ?`)
      .bind(sharedSurvives)
      .first();
    expect(survivesRow, "asset still referenced by a survivor must be kept").not.toBeNull();
  });
});

// P1 regression: D1 caps a single statement at 100 bound parameters. The keep
// set (servable rn<=2 + patch bases) easily exceeds 100 for a project with many
// tuples, and a reap batch can carry >50 update ids. The old code bound both
// into single statements and threw `too many SQL variables`, silently aborting
// the project. The fix keeps the keep set out of SQL entirely and chunks every
// id-list statement. This exercises both ceilings in one project.
describe("OTA reaper: D1 parameter ceilings (P1)", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-pc-${suffix}`;
  const rv = "60.0.0";
  // Many branches => the keep set (servable rn<=2 + patch bases) crosses D1's
  // 100-parameter ceiling. The OLD code bound that whole set into the candidate
  // query's NOT IN and threw `too many SQL variables`.
  const branchCount = 110;
  const reapableBranch = `branch-pc-reap-${suffix}`;

  beforeAll(async () => {
    await insertOrg(`org-pc-${suffix}`, `pc-org-${suffix}`);
    await insertProject(projectId, `org-pc-${suffix}`, `pc-app-${suffix}`);

    // 60 branches each with a current update => ~60 servable keep ids; each is
    // also a launch-asset base => ~60 more base ids. Keep set > 100 total.
    for (let index = 0; index < branchCount; index += 1) {
      const branchId = `branch-pc-${index}-${suffix}`;
      await insertBranch(branchId, projectId, `b${index}`);
      await insertChannel(`chan-pc-${index}-${suffix}`, projectId, branchId, `chan-${index}`);
      const currentId = `pc-cur-${index}-${suffix.padEnd(8, "0")}`;
      const hash = `hashpc-cur-${index}-${suffix}`;
      await insertAsset(hash);
      await insertUpdate({
        id: currentId,
        branchId,
        groupId: `grp-pc-cur-${index}-${suffix}`,
        runtimeVersion: rv,
        platform: "ios",
        createdAt: "2099-01-01T00:00:00.000Z",
      });
      await linkAsset(currentId, hash, true);
    }

    // One branch with 95 OLD reapable updates (beyond IN_CHUNK=80) shielded by a
    // newest survivor, plus enough filler to push them out of the base window.
    await insertBranch(reapableBranch, projectId, "reap");
    await insertChannel(`chan-pc-reap-${suffix}`, projectId, reapableBranch, "reap");
    for (let index = 0; index < 95; index += 1) {
      const id = `pc-reap-${String(index).padStart(2, "0")}-${suffix.padEnd(8, "0")}`;
      const hash = `hashpc-reap-${index}-${suffix}`;
      await insertAsset(hash);
      await insertUpdate({
        id,
        branchId: reapableBranch,
        groupId: `grp-pc-reap-${index}-${suffix}`,
        runtimeVersion: rv,
        platform: "ios",
        createdAt: `2020-01-01T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
      });
      await linkAsset(id, hash, true);
    }
    // Newest survivor on the reap branch (shields the 95 as not-newest).
    const survivorId = `pc-survivor-${suffix.padEnd(8, "0")}`;
    await insertAsset(`hashpc-survivor-${suffix}`);
    await insertUpdate({
      id: survivorId,
      branchId: reapableBranch,
      groupId: `grp-pc-survivor-${suffix}`,
      runtimeVersion: rv,
      platform: "ios",
      createdAt: "2099-06-01T00:00:00.000Z",
    });
    await linkAsset(survivorId, `hashpc-survivor-${suffix}`, true);
  });

  it("reaps a >IN_CHUNK batch under a >100-id keep set without a D1 variable overflow", async () => {
    // The OLD code threw `too many SQL variables` here; the fix must reap the
    // 85 oldest reapable updates (95 minus the 10 protected by the base window).
    const { queries, testEnv } = countingEnv();
    const result = await run(reapUpdates({ cutoff: computeCutoff(90) }), testEnv);
    expect(result.updatesDeleted).toBeGreaterThan(IN_CHUNK_THRESHOLD);
    // Each update is its own group: a query per group would exceed this.
    expect(queries.total).toBeLessThan(IN_CHUNK_THRESHOLD);

    // Every current/servable update on the 60 keep branches survives.
    const survivorCount = await env.DB.prepare(
      `SELECT COUNT(*) AS total FROM "updates" u JOIN "branches" b ON u."branch_id" = b."id" WHERE b."project_id" = ? AND u."created_at" >= '2099-01-01T00:00:00.000Z'`,
    )
      .bind(projectId)
      .first<{ total: number }>();
    expect(survivorCount?.total).toBe(branchCount + 1);
  });

  it("asks D1 nothing about patches while none is past the TTL", async () => {
    const { queries, testEnv } = countingEnv();
    await run(reapPatches({ patchCutoff: PATCH_CUTOFF }), testEnv);
    // The project list, and the update candidates of each project.
    const projects = await env.DB.prepare(`SELECT COUNT(*) AS total FROM "projects"`).first<{
      total: number;
    }>();
    expect(queries.total).toBe(1 + (projects?.total ?? 0));
  });
});

// The manifest route never serves an embedded baseline, so baselines registered
// after an update or a rollback directive must not make it look superseded.
describe("OTA reaper: embedded baselines do not shield served rows", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-eb-${suffix}`;
  const reachable = `branch-eb-reachable-${suffix}`;
  const unlinked = `branch-eb-unlinked-${suffix}`;
  const manyBaselines = `branch-eb-many-${suffix}`;
  const fallback = `branch-eb-fallback-${suffix}`;
  const branches = [reachable, unlinked, manyBaselines, fallback];

  const seed = async (
    branchId: string,
    name: string,
    day: number,
    options: Pick<
      Parameters<typeof insertUpdate>[0],
      "isEmbedded" | "isRollback" | "rolloutPercentage"
    > = {},
  ) => {
    const id = `${name}-${branchId}`;
    await insertUpdate({
      id,
      branchId,
      groupId: `grp-${id}`,
      runtimeVersion: "70.0.0",
      platform: "ios",
      createdAt: `2020-03-${String(day).padStart(2, "0")}T00:00:00.000Z`,
      ...options,
    });
    if (!options.isRollback) {
      await insertAsset(`hash-${id}`);
      await linkAsset(id, `hash-${id}`, true);
    }
    return id;
  };

  beforeAll(async () => {
    await insertOrg(`org-eb-${suffix}`, `eb-org-${suffix}`);
    await insertProject(projectId, `org-eb-${suffix}`, `eb-app-${suffix}`);
    for (const branchId of branches) {
      await insertBranch(branchId, projectId, branchId);
    }
    for (const branchId of [reachable, fallback]) {
      await insertChannel(`chan-${branchId}`, projectId, branchId, `chan-${branchId}`);
    }

    for (const branchId of [reachable, unlinked]) {
      await seed(branchId, "bad", 1);
      await seed(branchId, "directive", 2, { isRollback: true });
      await seed(branchId, "baseline-old", 3, { isEmbedded: "retired" });
      await seed(branchId, "baseline-new", 4, { isEmbedded: true });
    }

    // Enough baselines to push the live update out of the patch-base window. On
    // the fallback branch the fully rolled out directive below two partial
    // rollouts is what devices outside both get.
    await seed(manyBaselines, "live", 1);
    await seed(fallback, "live", 1, { isRollback: true });
    await seed(fallback, "partial-1", 2, { rolloutPercentage: 20 });
    await seed(fallback, "partial-2", 3, { rolloutPercentage: 10 });
    for (const branchId of [manyBaselines, fallback]) {
      for (let index = 0; index < 12; index += 1) {
        await seed(branchId, `retired-${index}`, 4 + index, { isEmbedded: "retired" });
      }
      await seed(branchId, "current", 20, { isEmbedded: true });
    }

    await run(reapUpdates({ cutoff: UPDATE_CUTOFF }));
  });

  it("keeps the rollback directive devices are being served", async () => {
    await expect(survivingIds(reachable)).resolves.toContain(`directive-${reachable}`);
  });

  it("keeps it on a branch no channel reaches either", async () => {
    await expect(survivingIds(unlinked)).resolves.toContain(`directive-${unlinked}`);
  });

  it("keeps a live update followed by more baselines than the patch-base window", async () => {
    await expect(survivingIds(manyBaselines)).resolves.toContain(`live-${manyBaselines}`);
  });

  it("keeps the full rollout below two partial ones", async () => {
    const survivors = await survivingIds(fallback);
    expect(survivors).toContain(`live-${fallback}`);
    expect(survivors).toContain(`partial-1-${fallback}`);
    expect(survivors).toContain(`partial-2-${fallback}`);
  });

  it("still reaps retired baselines outside the patch-base window", async () => {
    const survivors = await survivingIds(manyBaselines);
    // The current baseline and the ten newest retired ones fill the window.
    expect(survivors).not.toContain(`retired-0-${manyBaselines}`);
    expect(survivors).not.toContain(`retired-1-${manyBaselines}`);
    expect(survivors).toContain(`retired-2-${manyBaselines}`);
    expect(survivors).toContain(`current-${manyBaselines}`);
  });
});

describe("OTA reaper: the patch bases of the newest update", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-pw-${suffix}`;
  const branchId = `branch-pw-${suffix}`;
  // Newest first. The newest one is what the others are patched to.
  const published = Array.from(
    { length: DEFAULT_PATCH_BASE_WINDOW + 2 },
    (_, index) => `pw-${String(index)}-${suffix}`,
  );

  beforeAll(async () => {
    await insertOrg(`org-pw-${suffix}`, `pw-org-${suffix}`);
    await insertProject(projectId, `org-pw-${suffix}`, `pw-app-${suffix}`);
    await insertBranch(branchId, projectId, "main");
    for (const [index, id] of published.entries()) {
      await insertAsset(`hash-${id}`);
      await insertUpdate({
        id,
        branchId,
        groupId: `grp-${id}`,
        runtimeVersion: "90.0.0",
        platform: "ios",
        createdAt: `2020-01-${String(28 - index)}T00:00:00.000Z`,
      });
      await linkAsset(id, `hash-${id}`, true);
    }
  });

  it("keeps a full default window of them besides that update", async () => {
    await run(reapUpdates({ cutoff: UPDATE_CUTOFF }));
    await expect(survivingIds(branchId)).resolves.toStrictEqual(
      new Set(published.slice(0, DEFAULT_PATCH_BASE_WINDOW + 1)),
    );
  });
});

// Every finished runtime version leaves patch bases that stay candidates forever
// and are never deleted; they are the oldest rows, so they come first.
describe("OTA reaper: protected rows do not block the ones behind them", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-st-${suffix}`;
  const branchId = `branch-st-${suffix}`;
  const failingProjectId = `proj-st-failing-${suffix}`;
  const rv = "80.0.0";
  const retiredRuntimes = 12;
  const publishes = 13;

  beforeAll(async () => {
    await insertOrg(`org-st-${suffix}`, `st-org-${suffix}`);
    await insertProject(projectId, `org-st-${suffix}`, `st-app-${suffix}`);
    await insertProject(failingProjectId, `org-st-${suffix}`, `st-failing-${suffix}`);
    await insertBranch(branchId, projectId, "main");
    await insertChannel(`chan-st-${suffix}`, projectId, branchId);

    const hash = `hash-st-${suffix}`;
    await insertAsset(hash);
    const publish = async (id: string, options: Partial<Parameters<typeof insertUpdate>[0]>) => {
      await insertUpdate({
        id,
        branchId,
        groupId: `grp-${id}`,
        runtimeVersion: rv,
        platform: "ios",
        createdAt: OLD,
        ...options,
      });
      await linkAsset(id, hash, true);
    };

    for (let runtime = 0; runtime < retiredRuntimes; runtime += 1) {
      for (let index = 0; index < 10; index += 1) {
        await publish(`st-kept-${runtime}-${index}-${suffix}`, {
          runtimeVersion: `${runtime}.0.0`,
          createdAt: `2020-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
        });
      }
    }
    // Co-published iOS + Android groups; the two oldest leave the patch-base
    // window. In group 0 a third member, the only update of its runtime, stays.
    for (let index = 0; index < publishes; index += 1) {
      for (const platform of ["ios", "android"]) {
        await publish(`st-${platform}-${index}-${suffix}`, {
          platform,
          groupId: `grp-st-${index}-${suffix}`,
          createdAt: `2021-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        });
      }
    }
    await publish(`st-sibling-${suffix}`, {
      groupId: `grp-st-0-${suffix}`,
      runtimeVersion: "only.0.0",
    });
  });

  it("reaps whole groups behind more than a batch of protected rows, past a failing project", async () => {
    const FailingUpdateRepo = overrideUpdateRepo((repo) => ({
      findReapableUpdates: (params) =>
        params.projectId === failingProjectId
          ? Effect.die(new Error("D1 unavailable"))
          : repo.findReapableUpdates(params),
    }));

    const result = await run(
      reapUpdates({ cutoff: UPDATE_CUTOFF }).pipe(Effect.provide(FailingUpdateRepo)),
    );

    expect(result.updateProjectsFailed).toBe(1);
    const survivors = await survivingIds(branchId);
    expect(survivors).not.toContain(`st-ios-1-${suffix}`);
    expect(survivors).not.toContain(`st-android-1-${suffix}`);
    // Group 0 is past the window too, but one of its members is still served.
    expect(survivors).toContain(`st-ios-0-${suffix}`);
    expect(survivors).toContain(`st-android-0-${suffix}`);
    expect(survivors.size).toBe(retiredRuntimes * 10 + publishes * 2 + 1 - 2);
  });
});

// A run can die between two batches, after the rows that linked the first batch's
// assets are gone.
describe("OTA reaper: a run that dies between batches leaves no orphan assets", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-ib-${suffix}`;
  const branchId = `branch-ib-${suffix}`;
  const survivorId = `ib-survivor-${suffix}`;
  // Used by the oldest and the newest reapable update, so by both batches.
  const sharedHash = `hash-ib-shared-${suffix}`;
  // Oldest first, which is the order they are reaped in.
  const reapable = Array.from({ length: GC_BATCH_SIZE + 5 }, (_unused, index) => ({
    id: `ib-${index}-${suffix}`,
    hash: `hash-ib-${index}-${suffix}`,
    createdAt: new Date(Date.parse(OLD) + index * 1000).toISOString(),
  }));
  const oldest = `ib-0-${suffix}`;
  const newest = `ib-${reapable.length - 1}-${suffix}`;
  const secondBatch = reapable.slice(GC_BATCH_SIZE);

  const storedAssets = async () => {
    const { results } = await env.DB.prepare(`SELECT "hash" FROM "assets" WHERE "hash" LIKE ?`)
      .bind(`hash-ib-%-${suffix}`)
      .all<{ hash: string }>();
    const { objects } = await env.ASSETS_BUCKET.list({ prefix: "assets/hash-ib-" });
    return {
      rows: results.map((row) => row.hash).toSorted(),
      objects: objects.map((object) => object.key.replace("assets/", "")).toSorted(),
    };
  };

  beforeAll(async () => {
    await insertOrg(`org-ib-${suffix}`, `ib-org-${suffix}`);
    await insertProject(projectId, `org-ib-${suffix}`, `ib-app-${suffix}`);
    await insertBranch(branchId, projectId, "main");

    await insertAsset(sharedHash);
    await env.ASSETS_BUCKET.put(`assets/${sharedHash}`, new Uint8Array([1]));
    for (const { id, hash, createdAt } of [
      ...reapable,
      { id: survivorId, hash: undefined, createdAt: RECENT },
    ]) {
      await insertUpdate({
        id,
        branchId,
        groupId: `grp-${id}`,
        runtimeVersion: "90.0.0",
        platform: "ios",
        createdAt,
      });
      // Not launch assets: those would make the newest ones protected patch bases.
      if (hash !== undefined) {
        await insertAsset(hash);
        await env.ASSETS_BUCKET.put(`assets/${hash}`, new Uint8Array([1]));
        await linkAsset(id, hash, false);
      }
    }
    await linkAsset(oldest, sharedHash, false);
    await linkAsset(newest, sharedHash, false);
  });

  it("collects the finished batch's assets, and the rest on the next run", async () => {
    const FailingUpdateRepo = overrideUpdateRepo((repo) => ({
      deleteUpdateRows: (params) =>
        params.updateIds.includes(newest)
          ? Effect.die(new Error("D1 unavailable"))
          : repo.deleteUpdateRows(params),
    }));
    const interrupted = await run(reapUpdatesAndAssets().pipe(Effect.provide(FailingUpdateRepo)));

    expect(interrupted.updateProjectsFailed).toBe(1);
    await expect(survivingIds(branchId)).resolves.toStrictEqual(
      new Set([...secondBatch.map((update) => update.id), survivorId]),
    );
    // The shared asset lost one referrer, but the second batch still has the other.
    const leftHashes = [...secondBatch.map((update) => update.hash), sharedHash].toSorted();
    await expect(storedAssets()).resolves.toStrictEqual({ rows: leftHashes, objects: leftHashes });

    const retried = await run(reapUpdatesAndAssets());

    expect(retried.updateProjectsFailed).toBe(0);
    await expect(survivingIds(branchId)).resolves.toStrictEqual(new Set([survivorId]));
    await expect(storedAssets()).resolves.toStrictEqual({ rows: [], objects: [] });
  });
});
