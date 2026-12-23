import { Context, Effect, Layer } from "effect";

import type { Compilable } from "kysely";

import { d1Batch, kyselyDb } from "../cloudflare/db";
import { publishCreatedAt } from "../domain/signed-update-recency";
import { Conflict, NotFound } from "../errors";
import { toDbNull } from "../lib/nullable";
import { bumpChannelsReachingBranch } from "./channel-cache-version";
import { fetchUpdatesByIds } from "./update-fetch-sql";
import { queryLatestLaunchAssetHash, queryLatestServedRow } from "./update-latest-sql";
import { queryUpdatesByProject } from "./update-list-sql";
import { queryPatchBases } from "./update-patch-base-sql";
import { updateReaperQueries } from "./update-reaper-sql";
import { activeRolloutGuard, queryHasActiveRollout, runUpdateRollout } from "./update-rollout-sql";
import {
  buildBaselineReplaceStatements,
  buildUpdateInsertStatements,
  describeInsertConflict,
  selectUpdateRow,
  toUpdate,
} from "./update-row-mapping";

import type { Platform, UpdateAssetRefModel, UpdateModel } from "../models";
import type { LatestServedRow, LatestTupleParams } from "./update-latest-sql";
import type { PatchBaseQueryParams, PatchBaseRow } from "./update-patch-base-sql";
import type { UpdateReaperQueries } from "./update-reaper-sql";
import type { RolloutEditParams, RolloutEditResult } from "./update-rollout-sql";
import type { UpdateSortKey, UpdateSortOrder } from "./update-row-mapping";

export type { UpdateSortKey, UpdateSortOrder };

// -- Port ------------------------------------------------------------------

export type UpdateGroupMember = Pick<
  UpdateModel,
  "id" | "branchId" | "platform" | "runtimeVersion"
>;

export interface UpdateRepository extends UpdateReaperQueries {
  // Both inserts also invalidate the branch's cached manifests, in one batch.
  readonly insert: (params: {
    // Optional client-chosen id (signed renders bind to it); else server UUID.
    readonly id?: string;
    readonly branchId: string;
    readonly runtimeVersion: string;
    readonly platform: Platform;
    readonly message: string;
    readonly metadataJson: string;
    readonly extraJson: string | null;
    readonly groupId: string;
    readonly rolloutPercentage: number;
    readonly isRollback: boolean;
    readonly signature: string | null;
    readonly certificateChain: string | null;
    readonly manifestBody: string | null;
    readonly directiveBody: string | null;
    readonly fingerprintHash: string | null;
    readonly gitCommit: string | null;
    readonly gitDirty: boolean;
    // Replaces the tuple's current baseline, and any earlier registration of
    // this same id, in the insert's own batch: a failed insert changes nothing.
    readonly isEmbedded?: boolean;
    // Stamp of a row without a served commitTime; defaults to the server clock.
    readonly createdAt?: string;
    readonly assets: readonly UpdateAssetRefModel[];
    // Conflict (not a defect) when a pinned `id` collides with a PK (clean 409).
  }) => Effect.Effect<UpdateModel, Conflict>;

  readonly insertBatch: (params: {
    readonly branchId: string;
    readonly groupId: string;
    readonly updates: readonly {
      // A signed copy's own manifest id; else server UUID.
      readonly id: string | undefined;
      // As for insert(). Rows on one tuple need distinct values.
      readonly createdAt: string;
      readonly runtimeVersion: string;
      readonly platform: Platform;
      readonly message: string;
      readonly metadataJson: string;
      readonly extraJson: string | null;
      readonly rolloutPercentage: number;
      readonly isRollback: boolean;
      readonly signature: string | null;
      readonly certificateChain: string | null;
      readonly manifestBody: string | null;
      readonly directiveBody: string | null;
      readonly fingerprintHash: string | null;
      readonly assets: readonly UpdateAssetRefModel[];
    }[];
  }) => Effect.Effect<readonly UpdateModel[], Conflict>;

  /** The newest `limit` updates of a fingerprint, embedded baselines included. */
  readonly listByProjectAndFingerprint: (params: {
    readonly projectId: string;
    readonly fingerprintHash: string;
    readonly limit: number;
  }) => Effect.Effect<readonly UpdateModel[]>;

  readonly findByProject: (params: {
    readonly projectId: string;
    readonly branchId?: readonly string[];
    readonly platform?: Platform;
    readonly runtimeVersion?: string;
    readonly fingerprintHash?: string;
    readonly query?: string;
    // Omitted/false = published updates only; true = embedded baselines only.
    readonly isEmbedded?: boolean;
    readonly sort: UpdateSortKey;
    readonly order: UpdateSortOrder;
    readonly limit: number;
    readonly offset: number;
  }) => Effect.Effect<{ readonly items: readonly UpdateModel[]; readonly total: number }>;

  readonly findById: (params: { readonly id: string }) => Effect.Effect<UpdateModel, NotFound>;

  /** Oldest first. Group ids come from the client: the rows may span branches. */
  readonly findByGroupId: (params: {
    readonly groupId: string;
  }) => Effect.Effect<readonly UpdateModel[]>;

  /** The same rows without their manifests, for the check before a publish. */
  readonly findGroupMembers: (params: {
    readonly groupId: string;
  }) => Effect.Effect<readonly UpdateGroupMember[]>;

  readonly findAssetsByUpdateId: (params: {
    readonly updateId: string;
  }) => Effect.Effect<readonly UpdateAssetRefModel[]>;

  readonly findLaunchAssetHashByUpdateId: (params: {
    readonly updateId: string;
  }) => Effect.Effect<string | null>;

  readonly findLatestLaunchAssetHash: (params: LatestTupleParams) => Effect.Effect<string | null>;

  // The single newest row the server will serve for a tuple (incl. rollback
  // directives) — read by the clock-skew guard (domain/signed-update-recency.ts).
  readonly findLatestServedRow: (
    params: LatestTupleParams,
  ) => Effect.Effect<LatestServedRow | null>;

  readonly listPatchBases: (params: PatchBaseQueryParams) => Effect.Effect<readonly PatchBaseRow[]>;

  /** Change a rollout where that is still allowed, and invalidate cached manifests. */
  readonly updateRollout: (params: RolloutEditParams) => Effect.Effect<RolloutEditResult>;

  readonly hasActiveRollout: (params: LatestTupleParams) => Effect.Effect<boolean>;
}

export class UpdateRepo extends Context.Service<UpdateRepo, UpdateRepository>()("api/UpdateRepo") {}

// -- D1 Adapter ------------------------------------------------------------

// A UNIQUE/PK rejection is a normal, attacker-/operator-reachable input, and a
// foreign key or rollout guard one a lost race, not a defect: map them to a typed
// Conflict (clean 409, not 500). The message is keyed on
// the constraint that actually fired so an asset/baseline collision is not
// misreported as an update-id collision. Anything else stays a defect (re-died).
const runInsertBatch = (statements: readonly Compilable[], ids: readonly string[]) =>
  d1Batch(statements).pipe(
    Effect.catchDefect((cause) => {
      const message = describeInsertConflict(String(cause), ids.join(", "));
      return message === undefined ? Effect.die(cause) : Effect.fail(new Conflict({ message }));
    }),
  );

export const UpdateRepoLive = Layer.succeed(UpdateRepo, {
  ...updateReaperQueries,

  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const id = params.id ?? crypto.randomUUID();
      const createdAt = publishCreatedAt({
        manifestBody: params.manifestBody,
        directiveBody: params.directiveBody,
        fallback: params.createdAt ?? new Date().toISOString(),
      });
      const isEmbedded = params.isEmbedded ?? false;

      const insertStatements = buildUpdateInsertStatements(db, {
        id,
        branchId: params.branchId,
        runtimeVersion: params.runtimeVersion,
        platform: params.platform,
        message: params.message,
        metadataJson: params.metadataJson,
        extraJson: params.extraJson,
        groupId: params.groupId,
        rolloutPercentage: params.rolloutPercentage,
        isRollback: params.isRollback,
        signature: params.signature,
        certificateChain: params.certificateChain,
        manifestBody: params.manifestBody,
        directiveBody: params.directiveBody,
        fingerprintHash: params.fingerprintHash,
        gitCommit: params.gitCommit,
        gitDirty: params.gitDirty,
        isEmbedded,
        createdAt,
        assets: params.assets,
      });
      yield* runInsertBatch(
        [
          activeRolloutGuard(db, params),
          ...(isEmbedded ? buildBaselineReplaceStatements(db, { ...params, id }) : []),
          ...insertStatements,
          bumpChannelsReachingBranch(db, params.branchId),
        ],
        [id],
      );

      const [inserted] = yield* fetchUpdatesByIds(db, [id]);
      if (!inserted) {
        return yield* new Conflict({
          message: "This update was deleted right after it was stored",
        });
      }
      return inserted;
    }),

  insertBatch: (params) =>
    Effect.gen(function* () {
      if (params.updates.length === 0) {
        return [];
      }

      const db = yield* kyselyDb;
      const updatesWithIds = params.updates.map((update) => ({
        ...update,
        id: update.id ?? crypto.randomUUID(),
      }));

      const statements = updatesWithIds.flatMap((update) =>
        buildUpdateInsertStatements(db, {
          id: update.id,
          branchId: params.branchId,
          runtimeVersion: update.runtimeVersion,
          platform: update.platform,
          message: update.message,
          metadataJson: update.metadataJson,
          extraJson: update.extraJson,
          groupId: params.groupId,
          rolloutPercentage: update.rolloutPercentage,
          isRollback: update.isRollback,
          signature: update.signature,
          certificateChain: update.certificateChain,
          manifestBody: update.manifestBody,
          directiveBody: update.directiveBody,
          fingerprintHash: update.fingerprintHash,
          // No fresh git provenance on a republish (server-side promote).
          gitCommit: null,
          gitDirty: false,
          // Republished updates are never the embedded baseline.
          isEmbedded: false,
          createdAt: publishCreatedAt({
            manifestBody: update.manifestBody,
            directiveBody: update.directiveBody,
            fallback: update.createdAt,
          }),
          assets: update.assets,
        }),
      );

      yield* runInsertBatch(
        [
          ...params.updates.map((update) => activeRolloutGuard(db, { ...params, ...update })),
          ...statements,
          bumpChannelsReachingBranch(db, params.branchId),
        ],
        updatesWithIds.map((row) => row.id),
      );

      const inserted = yield* fetchUpdatesByIds(
        db,
        updatesWithIds.map((row) => row.id),
      );
      const byId = new Map(inserted.map((row) => [row.id, row]));
      return updatesWithIds.flatMap((row) => {
        const found = byId.get(row.id);
        return found ? [found] : [];
      });
    }),

  findByProject: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => queryUpdatesByProject(db, params))),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        selectUpdateRow(
          db.selectFrom("updates").where("updates.id", "=", params.id),
        ).executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Update not found" });
      }

      return toUpdate(row);
    }),

  findByGroupId: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const rows = yield* Effect.promise(async () =>
        selectUpdateRow(db.selectFrom("updates").where("updates.group_id", "=", params.groupId))
          .orderBy("updates.created_at")
          .orderBy("updates.id")
          .execute(),
      );

      return rows.map(toUpdate);
    }),

  findGroupMembers: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("updates")
          .select(["id", "branch_id", "runtime_version"])
          .select((eb) => eb.ref("platform").$castTo<Platform>().as("platform"))
          .where("group_id", "=", params.groupId)
          .execute(),
      );

      return rows.map((row) => ({
        id: row.id,
        branchId: row.branch_id,
        platform: row.platform,
        runtimeVersion: row.runtime_version,
      }));
    }),

  listByProjectAndFingerprint: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const rows = yield* Effect.promise(async () =>
        selectUpdateRow(
          db
            .selectFrom("updates")
            .where("updates.branch_id", "in", (eb) =>
              eb
                .selectFrom("branches")
                .select("branches.id")
                .where("branches.project_id", "=", params.projectId),
            )
            .where("updates.fingerprint_hash", "=", params.fingerprintHash),
        )
          .orderBy("updates.created_at", "desc")
          .orderBy("updates.id", "desc")
          .limit(params.limit)
          .execute(),
      );

      return rows.map(toUpdate);
    }),

  findAssetsByUpdateId: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("update_assets")
          .innerJoin("assets", "assets.hash", "update_assets.asset_hash")
          .select([
            "update_assets.asset_key",
            "update_assets.asset_hash",
            "update_assets.is_launch",
            "assets.content_checksum",
          ])
          .where("update_assets.update_id", "=", params.updateId)
          .execute(),
      );

      return rows.map((row) => ({
        key: row.asset_key,
        hash: row.asset_hash,
        isLaunch: row.is_launch === 1,
        // assets.content_checksum is NOT NULL (TEXT NOT NULL DEFAULT '' since
        // migration 0010, backfilled to the file hash) so it is always present.
        contentChecksum: row.content_checksum,
      }));
    }),

  findLaunchAssetHashByUpdateId: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("update_assets")
          .select("asset_hash")
          .where("update_id", "=", params.updateId)
          .where("is_launch", "=", 1)
          .executeTakeFirst(),
      );
      return toDbNull(row?.asset_hash);
    }),

  findLatestLaunchAssetHash: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => queryLatestLaunchAssetHash(db, params))),

  findLatestServedRow: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => queryLatestServedRow(db, params))),

  listPatchBases: (params) => kyselyDb.pipe(Effect.flatMap((db) => queryPatchBases(db, params))),

  updateRollout: (params) => kyselyDb.pipe(Effect.flatMap((db) => runUpdateRollout(db, params))),

  hasActiveRollout: (params) =>
    kyselyDb.pipe(Effect.flatMap((db) => queryHasActiveRollout(db, params))),
});
