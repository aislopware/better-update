import { toOptional } from "@better-update/type-guards";

import type { Kysely, SelectQueryBuilder } from "kysely";

import { PUBLISH_DURING_ROLLOUT_MESSAGE } from "../domain/rollout-refusal";

import type { DB } from "../db/schema";
import type { Platform, UpdateAssetRefModel, UpdateModel } from "../models";

/**
 * `updates.is_embedded` of a baseline that a newer binary's baseline replaced
 * for the same (branch, runtime version, platform). Servable queries read
 * `is_embedded = 0` and the one-baseline-per-tuple index covers `= 1`, so a
 * retired baseline is never served as an update and does not block the new
 * one; the reaper may remove it once it leaves the patch-base window.
 */
export const EMBEDDED_RETIRED = 2;

// Row shape + the row->model mapper + the shared column selection for the
// updates table, extracted from updates.ts to keep that adapter under the
// file-length budget. Pure Kysely builders + a pure mapper; no I/O (the caller
// passes the bound `Kysely`/`SelectQueryBuilder` so this file never runs a query).

export type UpdateSortKey = "createdAt" | "runtimeVersion" | "platform" | "rolloutPercentage";

export type UpdateSortOrder = "asc" | "desc";

// Maps the public sort key to the qualified `updates` column ordered on. Lives
// here beside the row selection so the sort surface and column shape stay together.
export const updateSortColumns: Record<
  UpdateSortKey,
  | "updates.created_at"
  | "updates.runtime_version"
  | "updates.platform"
  | "updates.rollout_percentage"
> = {
  createdAt: "updates.created_at",
  runtimeVersion: "updates.runtime_version",
  platform: "updates.platform",
  rolloutPercentage: "updates.rollout_percentage",
};

export interface UpdateRow {
  id: string;
  branch_id: string;
  runtime_version: string;
  platform: Platform;
  message: string;
  metadata_json: string;
  extra_json: string | null;
  group_id: string;
  rollout_percentage: number;
  is_rollback: number;
  signature: string | null;
  certificate_chain: string | null;
  manifest_body: string | null;
  directive_body: string | null;
  fingerprint_hash: string | null;
  git_commit: string | null;
  git_dirty: number;
  // 0 = an OTA update, 1 = the current embedded baseline of its tuple,
  // 2 = a baseline replaced by a newer binary's (see EMBEDDED_RETIRED).
  is_embedded: number;
  // A correlated scalar subselect (COALESCE(SUM(...), 0)); Kysely types every
  // scalar subquery as nullable, so this mirrors the inferred row shape.
  total_asset_size: number | null;
  // Correlated subselect on branches; NULL only if the branch row vanished
  // mid-read (the FK normally guarantees presence).
  branch_name: string | null;
  created_at: string;
}

/**
 * Apply the full update-row selection to an `updates`-scoped query: the scalar
 * columns, the `platform` column narrowed to the {@link Platform} union, and the
 * computed `total_asset_size` (`COALESCE(SUM(assets.byte_size), 0)`) correlated
 * subselect — kept under the SAME `total_asset_size` alias so {@link toUpdate}
 * keeps working. The caller supplies the (already-filtered) builder and may chain
 * `orderBy`/`limit`/`offset`/`execute` on the result.
 */
export const selectUpdateRow = <Output>(qb: SelectQueryBuilder<DB, "updates", Output>) =>
  qb
    .select([
      "updates.id",
      "updates.branch_id",
      "updates.runtime_version",
      "updates.message",
      "updates.metadata_json",
      "updates.extra_json",
      "updates.group_id",
      "updates.rollout_percentage",
      "updates.is_rollback",
      "updates.signature",
      "updates.certificate_chain",
      "updates.manifest_body",
      "updates.directive_body",
      "updates.fingerprint_hash",
      "updates.git_commit",
      "updates.git_dirty",
      "updates.is_embedded",
      "updates.created_at",
    ])
    .select((eb) => eb.ref("updates.platform").$castTo<Platform>().as("platform"))
    .select((eb) =>
      eb
        .selectFrom("update_assets")
        .innerJoin("assets", "assets.hash", "update_assets.asset_hash")
        .whereRef("update_assets.update_id", "=", "updates.id")
        .select((agg) =>
          agg.fn.coalesce(agg.fn.sum<number | null>("assets.byte_size"), agg.lit(0)).as("total"),
        )
        .as("total_asset_size"),
    )
    .select((eb) =>
      eb
        .selectFrom("branches")
        .whereRef("branches.id", "=", "updates.branch_id")
        .select("branches.name")
        .as("branch_name"),
    );

// Kysely insert builders for one update row + its update_assets, shared by
// insert() and insertBatch() so the column mapping lives in one place. `db` is
// passed in to keep this file I/O-free (it only builds statements, never runs
// them — the caller batches + executes them).
export const buildUpdateInsertStatements = (
  db: Kysely<DB>,
  row: {
    readonly id: string;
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
    readonly isEmbedded: boolean;
    readonly createdAt: string;
    readonly assets: readonly UpdateAssetRefModel[];
  },
) => [
  db.insertInto("updates").values({
    id: row.id,
    branch_id: row.branchId,
    runtime_version: row.runtimeVersion,
    platform: row.platform,
    message: row.message,
    metadata_json: row.metadataJson,
    extra_json: row.extraJson,
    group_id: row.groupId,
    rollout_percentage: row.rolloutPercentage,
    is_rollback: row.isRollback ? 1 : 0,
    signature: row.signature,
    certificate_chain: row.certificateChain,
    manifest_body: row.manifestBody,
    directive_body: row.directiveBody,
    fingerprint_hash: row.fingerprintHash,
    git_commit: row.gitCommit,
    git_dirty: row.gitDirty ? 1 : 0,
    is_embedded: row.isEmbedded ? 1 : 0,
    created_at: row.createdAt,
  }),
  ...dedupeAssetRefsByKey(row.assets).map((asset) =>
    db.insertInto("update_assets").values({
      update_id: row.id,
      asset_key: asset.key,
      asset_hash: asset.hash,
      is_launch: asset.isLaunch ? 1 : 0,
    }),
  ),
];

/**
 * What makes room for a new embedded baseline, to run in the batch that inserts
 * it. The baseline is the patch base of first launches, so the old one may only
 * go when the new one is really stored. An earlier registration of the same
 * `id` is deleted; an OTA update with that id is left alone, and then collides
 * on the primary key.
 */
export const buildBaselineReplaceStatements = (
  db: Kysely<DB>,
  params: {
    readonly id: string;
    readonly branchId: string;
    readonly platform: Platform;
    readonly runtimeVersion: string;
  },
) => {
  const sameBaseline = db
    .selectFrom("updates")
    .select("id")
    .where("id", "=", params.id)
    .where("branch_id", "=", params.branchId)
    .where("platform", "=", params.platform)
    .where("runtime_version", "=", params.runtimeVersion)
    .where("is_embedded", "<>", 0);
  return [
    db.deleteFrom("update_assets").where("update_id", "in", sameBaseline),
    db.deleteFrom("updates").where("id", "in", sameBaseline),
    db
      .updateTable("updates")
      // Not 0: that would make the old binary's bundle a servable update.
      .set({ is_embedded: EMBEDDED_RETIRED })
      .where("branch_id", "=", params.branchId)
      .where("platform", "=", params.platform)
      .where("runtime_version", "=", params.runtimeVersion)
      .where("is_embedded", "=", 1),
  ];
};

/**
 * Collapse asset refs to one row per `key`. `update_assets` is keyed by
 * `(update_id, asset_key)`, and Expo names exported assets by content hash, so a
 * metadata entry repeated across the export yields the same basename `key` twice.
 * The create body is not hash-deduped (only the upload pass is), so without this
 * the second `INSERT` trips the primary key and rolls back the whole atomic
 * batch — which previously surfaced as a misleading "update id already exists"
 * 409 on a brand-new publish. Last-wins is safe: a repeated key is the same
 * content-addressed asset.
 */
export const dedupeAssetRefsByKey = (
  assets: readonly UpdateAssetRefModel[],
): readonly UpdateAssetRefModel[] => [
  ...new Map(assets.map((asset) => [asset.key, asset])).values(),
];

/**
 * Translate a D1 constraint defect of an update insert into a 409 message keyed
 * on the constraint that actually fired. The previous blanket mapping reported
 * every uniqueness rejection as "update id already exists", which masked an
 * `update_assets` duplicate-key collision as a (false) id collision and sent a
 * real publish-failure investigation chasing fingerprint/orphan-row theories.
 * Returns `undefined` when the cause is neither one of those, a foreign key
 * rejection nor the rollout guard (the caller re-dies: a genuine defect).
 */
export const describeInsertConflict = (cause: string, id: string): string | undefined => {
  if (cause.includes("NOT NULL constraint failed: updates.rollout_percentage")) {
    return PUBLISH_DURING_ROLLOUT_MESSAGE;
  }
  // The handlers check both references first, but a cleanup or a branch delete
  // can win the race; D1 does not say which of the two is gone.
  if (cause.includes("FOREIGN KEY constraint failed")) {
    return "An asset or the branch of this update was deleted while it was being published. Publish again.";
  }
  const marker = "UNIQUE constraint failed:";
  if (!cause.includes(marker)) {
    return undefined;
  }
  if (cause.includes("update_assets")) {
    return `Duplicate asset reference in update "${id}"`;
  }
  if (cause.includes("updates.branch_id")) {
    return "An embedded baseline already exists for this branch, runtime version and platform";
  }
  if (cause.includes("updates.id")) {
    return `An update with id "${id}" already exists`;
  }
  const detail = cause.slice(cause.indexOf(marker) + marker.length).trim();
  return detail
    ? `Update rejected by a uniqueness constraint: ${detail}`
    : "Update rejected by a uniqueness constraint";
};

export const toUpdate = (row: UpdateRow) =>
  ({
    id: row.id,
    branchId: row.branch_id,
    branchName: toOptional(row.branch_name),
    runtimeVersion: row.runtime_version,
    platform: row.platform,
    message: row.message,
    metadataJson: row.metadata_json,
    extraJson: row.extra_json,
    groupId: row.group_id,
    rolloutPercentage: row.rollout_percentage,
    isRollback: row.is_rollback === 1,
    signature: row.signature,
    certificateChain: row.certificate_chain,
    manifestBody: row.manifest_body,
    directiveBody: row.directive_body,
    fingerprintHash: row.fingerprint_hash,
    gitCommit: row.git_commit,
    gitDirty: row.git_dirty === 1,
    // A retired baseline is still a baseline, never an OTA update.
    isEmbedded: row.is_embedded !== 0,
    // SQL COALESCEs the SUM to 0, so the runtime value is always a number; the
    // `?? 0` only reconciles Kysely's defensively-nullable scalar-subquery type.
    totalAssetSize: row.total_asset_size ?? 0,
    createdAt: row.created_at,
  }) satisfies UpdateModel;
