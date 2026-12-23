import { Effect } from "effect";
import { chunk } from "es-toolkit";

import type { ExpressionBuilder, Kysely } from "kysely";

import { D1_IN_PARAM_CHUNK as IN_CHUNK, d1Batch, kyselyDb } from "../cloudflare/db";
import { bumpChannelsReachingBranch } from "./channel-cache-version";
import { EMBEDDED_RETIRED } from "./update-row-mapping";

import type { DB } from "../db/schema";
import type { ReapCandidate } from "../domain/ota-reaper";

// OTA-reaper D1 queries, kept out of the already large updates.ts adapter while
// staying in the repositories/ layer where Effect.promise / D1 access is
// permitted. The port signatures (UpdateReaperQueries) and their implementation
// (updateReaperQueries) both live here: UpdateRepository extends the one and
// UpdateRepoLive spreads the other, so a new reaper query touches this file only.
//
// D1 PARAMETER CEILING: D1 caps a single prepared statement at 100 bound
// parameters. None of the queries below bind a caller-controlled-length list
// into a single statement — variable-length id lists (reapIds, hashes) are
// CHUNKED at IN_CHUNK (the shared D1_IN_PARAM_CHUNK) so each statement stays
// well under the ceiling. The keep-id NOT-IN guard is applied in JS
// (application/ota-reaper.ts), never bound into SQL, so the keep set can grow
// without bound.

/** OTA-reaper query surface mixed into UpdateRepository. */
export interface UpdateReaperQueries {
  /**
   * Every update of `projectId` older than `cutoff` that the SQL keep clauses
   * (current embedded baseline, newest servable and newest fully rolled out per
   * tuple) allow to be reaped, oldest first. Deliberately unpaged: the caller
   * drops keep ids and incomplete groups in JS, and a page made only of such rows
   * would hide everything behind it. MUST be project-scoped: the caller's keep
   * guard is project-scoped, so a global candidate set would let project B's pass
   * reap an id that only project A's keep guard protects.
   */
  readonly findReapableUpdates: (params: {
    readonly projectId: string;
    readonly cutoff: string;
  }) => Effect.Effect<readonly ReapCandidate[]>;

  /** Asset hashes referenced (in `update_assets`) by the given update ids. */
  readonly findAssetHashesForUpdates: (params: {
    readonly updateIds: readonly string[];
  }) => Effect.Effect<readonly string[]>;

  /**
   * Delete those of the given asset rows that no update links to and return
   * their R2 keys. One statement checks and deletes, so a publish linking the
   * same hash meanwhile either keeps the row or fails; the caller deletes only
   * the returned objects, right away. Callers bound the list to one chunk.
   */
  readonly claimUnlinkedAssets: (params: {
    readonly hashes: readonly string[];
  }) => Effect.Effect<readonly string[]>;

  /**
   * The same claim for one page of all assets created before `createdBefore`, in
   * hash order after `afterHash`. `nextAfterHash` is absent on the last page.
   */
  readonly claimUnlinkedAssetPage: (params: {
    readonly createdBefore: string;
    readonly afterHash: string;
    readonly limit: number;
  }) => Effect.Effect<{
    readonly r2Keys: readonly string[];
    readonly nextAfterHash: string | undefined;
  }>;

  /**
   * Delete the given updates' `update_assets` + `updates` rows in ONE atomic D1
   * batch, so a failure never leaves half a group. Callers bound the list. The
   * same batch invalidates the cached manifests of `servedBranchIds`; the reaper
   * passes none, because it only takes updates that nothing serves.
   */
  readonly deleteUpdateRows: (params: {
    readonly updateIds: readonly string[];
    readonly servedBranchIds?: readonly string[];
  }) => Effect.Effect<{ readonly updatesDeleted: number }>;

  /** All surviving update ids in the project (for patch cross-ref). */
  readonly findSurvivingUpdateIdsByProject: (params: {
    readonly projectId: string;
  }) => Effect.Effect<readonly string[]>;

  /**
   * The newest TWO servable (is_embedded = 0) update ids per (branch, platform,
   * rv) across the branches: the manifest serving layer resolves over a LIMIT-2
   * window (latest + previous) and can serve the SECOND-newest as the rollout
   * fallback, so BOTH must be protected from reaping (clause 4).
   */
  readonly findServableUpdateIdsForBranches: (params: {
    readonly branchIds: readonly string[];
  }) => Effect.Effect<readonly string[]>;

  /** Current patch-base update ids for a project (clause 5). */
  readonly findPatchBaseUpdateIdsByProject: (params: {
    readonly projectId: string;
    readonly limit: number;
  }) => Effect.Effect<readonly string[]>;
}

// Strictly newer updates of the same tuple that the manifest route can serve.
// Embedded baselines do not count: the route never serves them, so one of them
// "shielding" the served row would let the reaper delete it.
export const newerServableUpdates = (eb: ExpressionBuilder<DB, "updates">) =>
  eb
    .selectFrom("updates as newer")
    .whereRef("newer.branch_id", "=", "updates.branch_id")
    .whereRef("newer.platform", "=", "updates.platform")
    .whereRef("newer.runtime_version", "=", "updates.runtime_version")
    .where("newer.is_embedded", "=", 0)
    .where((newerEb) =>
      newerEb(
        newerEb.refTuple("newer.created_at", "newer.id"),
        ">",
        newerEb.refTuple("updates.created_at", "updates.id"),
      ),
    );

const hasNewerServable = (
  eb: ExpressionBuilder<DB, "updates">,
  options: { readonly fullyRolledOut: boolean },
) =>
  eb.exists(
    newerServableUpdates(eb)
      .select((newerEb) => newerEb.lit(1).as("one"))
      .$if(options.fullyRolledOut, (qb) => qb.where("newer.rollout_percentage", "=", 100)),
  );

// Conservative reap-candidate query, scoped to one project: a row is returned
// only if it survives EVERY keep clause below. The served / reachable-branch /
// current-base keep guard (clauses 4+5) is applied in JS by the caller, NOT bound
// here, so the statement never comes near D1's parameter ceiling.
const queryReapableUpdates = (
  db: Kysely<DB>,
  params: { readonly projectId: string; readonly cutoff: string },
): Effect.Effect<readonly ReapCandidate[]> =>
  Effect.gen(function* () {
    const rows = yield* Effect.promise(async () =>
      db
        .selectFrom("updates")
        .select(["updates.id", "updates.group_id"])
        .select((eb) =>
          eb
            .selectFrom("updates as member")
            .select((memberEb) => memberEb.fn.countAll<number>().as("total"))
            .whereRef("member.group_id", "=", "updates.group_id")
            .as("group_size"),
        )
        .where("updates.branch_id", "in", (eb) =>
          eb
            .selectFrom("branches")
            .select("branches.id")
            .where("branches.project_id", "=", params.projectId),
        )
        .where("updates.created_at", "<", params.cutoff)
        .where((eb) =>
          eb.or([
            // (1) A retired baseline is never served, so no serving clause
            // applies to it. The current one (is_embedded = 1) matches neither
            // branch and is always kept: it is the first-launch patch base.
            eb("updates.is_embedded", "=", EMBEDDED_RETIRED),
            eb.and([
              eb("updates.is_embedded", "=", 0),
              // (2) NEVER reap the newest servable row per (branch, platform, rv).
              hasNewerServable(eb, { fullyRolledOut: false }),
              // (3) NEVER reap the newest fully rolled out one either: it is the
              // fallback for devices outside every partial rollout above it.
              eb.or([
                eb("updates.rollout_percentage", "!=", 100),
                hasNewerServable(eb, { fullyRolledOut: true }),
              ]),
            ]),
          ]),
        )
        .orderBy("updates.created_at", "asc")
        .orderBy("updates.id", "asc")
        .execute(),
    );

    return rows.map((row) => ({
      id: row.id,
      groupId: row.group_id,
      groupSize: row.group_size ?? 0,
    }));
  });

// Run `query(chunkIds)` once per chunk of `ids` (so a single statement never
// exceeds D1's parameter ceiling) and flatten the string results, de-duplicated.
// Empty input short-circuits.
const collectChunkedIds = (
  ids: readonly string[],
  query: (chunkIds: readonly string[]) => Promise<readonly string[]>,
): Effect.Effect<readonly string[]> =>
  Effect.gen(function* () {
    if (ids.length === 0) {
      return [];
    }
    const perChunk = yield* Effect.forEach(
      chunk([...ids], IN_CHUNK),
      (chunkIds) => Effect.promise(async () => query(chunkIds)),
      { concurrency: 1 },
    );
    return [...new Set(perChunk.flat())];
  });

const queryAssetHashesForUpdates = (
  db: Kysely<DB>,
  updateIds: readonly string[],
): Effect.Effect<readonly string[]> =>
  collectChunkedIds(updateIds, async (chunkIds) => {
    const rows = await db
      .selectFrom("update_assets")
      .select("asset_hash")
      .distinct()
      .where("update_id", "in", chunkIds)
      .execute();
    return rows.map((row) => row.asset_hash);
  });

const isUnlinkedAsset = (eb: ExpressionBuilder<DB, "assets">) =>
  eb.not(
    eb.exists(
      eb
        .selectFrom("update_assets")
        .select((linkEb) => linkEb.lit(1).as("one"))
        .whereRef("update_assets.asset_hash", "=", "assets.hash"),
    ),
  );

const runClaimUnlinkedAssets = (
  db: Kysely<DB>,
  hashes: readonly string[],
): Effect.Effect<readonly string[]> =>
  Effect.gen(function* () {
    if (hashes.length === 0) {
      return [];
    }
    const claimed = yield* Effect.promise(async () =>
      db
        .deleteFrom("assets")
        .where("hash", "in", hashes)
        .where(isUnlinkedAsset)
        .returning("r2_key")
        .execute(),
    );
    return claimed.map((row) => row.r2_key);
  });

const runClaimUnlinkedAssetPage = (
  db: Kysely<DB>,
  params: { readonly createdBefore: string; readonly afterHash: string; readonly limit: number },
) =>
  Effect.gen(function* () {
    const claimed = yield* Effect.promise(async () =>
      db
        .deleteFrom("assets")
        .where("hash", "in", (eb) =>
          eb
            .selectFrom("assets")
            .select("assets.hash")
            .where("assets.hash", ">", params.afterHash)
            .where("assets.created_at", "<", params.createdBefore)
            .where(isUnlinkedAsset)
            .orderBy("assets.hash")
            .limit(params.limit),
        )
        .returning(["hash", "r2_key"])
        .execute(),
    );
    return {
      r2Keys: claimed.map((row) => row.r2_key),
      // RETURNING promises no order.
      nextAfterHash:
        claimed.length < params.limit
          ? undefined
          : claimed
              .map((row) => row.hash)
              .toSorted()
              .at(-1),
    };
  });

const runDeleteUpdateRows = (
  db: Kysely<DB>,
  updateIds: readonly string[],
  servedBranchIds: readonly string[],
): Effect.Effect<{ readonly updatesDeleted: number }> =>
  Effect.gen(function* () {
    if (updateIds.length === 0) {
      return { updatesDeleted: 0 };
    }
    // Chunk so each DELETE ... IN (...) stays under D1's parameter ceiling, but
    // send every chunk in the same atomic batch (which D1 also counts as a single
    // query). Only the updates DELETEs return rows, so the row total is the count.
    const chunks = chunk([...updateIds], IN_CHUNK);
    const deletedRows = yield* d1Batch([
      ...chunks.map((ids) => db.deleteFrom("update_assets").where("update_id", "in", ids)),
      ...chunks.map((ids) => db.deleteFrom("updates").where("id", "in", ids).returning("id")),
      ...servedBranchIds.map((branchId) => bumpChannelsReachingBranch(db, branchId)),
    ]);
    return { updatesDeleted: deletedRows.flat().length };
  });

const querySurvivingUpdateIds = (
  db: Kysely<DB>,
  projectId: string,
): Effect.Effect<readonly string[]> =>
  Effect.gen(function* () {
    const rows = yield* Effect.promise(async () =>
      db
        .selectFrom("updates")
        .innerJoin("branches", "branches.id", "updates.branch_id")
        .select("updates.id")
        .where("branches.project_id", "=", projectId)
        .execute(),
    );
    return rows.map((row) => row.id);
  });

const queryServableUpdateIdsForBranches = (
  db: Kysely<DB>,
  branchIds: readonly string[],
): Effect.Effect<readonly string[]> =>
  collectChunkedIds(branchIds, async (chunkIds) => {
    // The newest TWO servable rows per (branch, platform, rv): the manifest
    // serving layer resolves over a LIMIT-2 window (latest + previous) and can
    // serve EITHER as the rollout fallback, so both rn=1 and rn=2 must be
    // protected. Baselines are never served and must not use up those two slots.
    const ranked = db
      .selectFrom("updates")
      .select("updates.id")
      .select((eb) =>
        eb.fn
          .agg<number>("row_number")
          .over((ob) =>
            ob
              .partitionBy(["updates.branch_id", "updates.platform", "updates.runtime_version"])
              .orderBy("updates.created_at", "desc")
              .orderBy("updates.id", "desc"),
          )
          .as("rn"),
      )
      .where("updates.branch_id", "in", chunkIds)
      .where("updates.is_embedded", "=", 0);
    const rows = await db
      .selectFrom(ranked.as("ranked"))
      .select("ranked.id")
      .where("ranked.rn", "<=", 2)
      .execute();
    return rows.map((row) => row.id);
  });

const queryPatchBaseUpdateIds = (
  db: Kysely<DB>,
  params: { readonly projectId: string; readonly limit: number },
): Effect.Effect<readonly string[]> =>
  Effect.gen(function* () {
    // Recent non-rollback launch-asset updates per (branch, rv, platform) tuple,
    // ranked newest-first and capped at `limit` per tuple, UNION the embedded
    // baselines. Mirrors queryPatchBases but at project scope (all tuples).
    const ranked = db
      .selectFrom("updates")
      .innerJoin("update_assets", (join) =>
        join
          .onRef("update_assets.update_id", "=", "updates.id")
          .on("update_assets.is_launch", "=", 1),
      )
      .select("updates.id")
      .select((eb) =>
        eb.fn
          .agg<number>("row_number")
          .over((ob) =>
            ob
              .partitionBy(["updates.branch_id", "updates.runtime_version", "updates.platform"])
              .orderBy("updates.created_at", "desc")
              .orderBy("updates.id", "desc"),
          )
          .as("rn"),
      )
      .where("updates.branch_id", "in", (eb) =>
        eb
          .selectFrom("branches")
          .select("branches.id")
          .where("branches.project_id", "=", params.projectId),
      )
      .where("updates.is_rollback", "=", 0);

    const recent = db
      .selectFrom(ranked.as("ranked"))
      .select("ranked.id")
      .where("ranked.rn", "<=", params.limit);

    const embedded = db
      .selectFrom("updates")
      .select("updates.id")
      .where("updates.branch_id", "in", (eb) =>
        eb
          .selectFrom("branches")
          .select("branches.id")
          .where("branches.project_id", "=", params.projectId),
      )
      .where("updates.is_embedded", "=", 1);

    const rows = yield* Effect.promise(async () => recent.union(embedded).execute());
    return rows.map((row) => row.id);
  });

/** The reaper half of UpdateRepoLive, spread into it by updates.ts. */
export const updateReaperQueries: UpdateReaperQueries = {
  findReapableUpdates: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => queryReapableUpdates(db, params))),

  findAssetHashesForUpdates: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => queryAssetHashesForUpdates(db, params.updateIds))),

  claimUnlinkedAssets: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => runClaimUnlinkedAssets(db, params.hashes))),

  claimUnlinkedAssetPage: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => runClaimUnlinkedAssetPage(db, params))),

  deleteUpdateRows: (params) =>
    kyselyDb.pipe(
      Effect.flatMap((db) =>
        runDeleteUpdateRows(db, params.updateIds, params.servedBranchIds ?? []),
      ),
    ),

  findSurvivingUpdateIdsByProject: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => querySurvivingUpdateIds(db, params.projectId))),

  findServableUpdateIdsForBranches: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => queryServableUpdateIdsForBranches(db, params.branchIds))),

  findPatchBaseUpdateIdsByProject: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => queryPatchBaseUpdateIds(db, params))),
};
