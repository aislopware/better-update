import { Context, Effect, Layer } from "effect";
import { sql } from "kysely";

import type { ExpressionBuilder, Kysely } from "kysely";

import { d1Batch, kyselyDb } from "../cloudflare/db";
import { Conflict, NotFound } from "../errors";
import { channelReferencesBranch } from "./channels-sql";
import { containsText, d1RunWithUniqueCheck, onMissingParent } from "./d1-helpers";

import type { DB } from "../db/schema";
import type { BranchModel } from "../models";

// -- Port ------------------------------------------------------------------

export type BranchSortKey = "name" | "createdAt" | "updateCount";

export type BranchSortOrder = "asc" | "desc";

/** A branch as stored, without the counts that a read of the branch reports. */
export type BranchRecord = Omit<BranchModel, "updateCount" | "channelNames" | "latestUpdateAt">;

export interface BranchRepository {
  readonly insert: (params: {
    readonly id: string;
    readonly projectId: string;
    readonly name: string;
    readonly isBuiltin: boolean;
    readonly createdAt: string;
  }) => Effect.Effect<void, Conflict | NotFound>;

  readonly findByProject: (params: {
    readonly projectId: string;
    readonly query?: string | undefined;
    readonly sort: BranchSortKey;
    readonly order: BranchSortOrder;
    readonly limit: number;
    readonly offset: number;
  }) => Effect.Effect<{ readonly items: readonly BranchModel[]; readonly total: number }>;

  readonly findById: (params: { readonly id: string }) => Effect.Effect<BranchRecord, NotFound>;

  /** With the counts, whose cost grows with every published update. */
  readonly findByIdWithStats: (params: {
    readonly id: string;
  }) => Effect.Effect<BranchModel, NotFound>;

  readonly findByProjectAndName: (params: {
    readonly projectId: string;
    readonly name: string;
  }) => Effect.Effect<BranchRecord, NotFound>;

  readonly updateName: (params: {
    readonly id: string;
    readonly name: string;
  }) => Effect.Effect<void, Conflict>;

  /**
   * Delete a branch with its updates. The rows that name the updates' sourcemap
   * objects go with them, so their R2 keys are returned for the caller to delete.
   */
  readonly delete: (params: {
    readonly id: string;
  }) => Effect.Effect<{ readonly sourcemapR2Keys: readonly string[] }, NotFound | Conflict>;
}

export class BranchRepo extends Context.Service<BranchRepo, BranchRepository>()("api/BranchRepo") {}

// -- D1 Adapter ------------------------------------------------------------

// group_concat has no portable ORDER BY, so the names come back in whatever
// order the scan produced and `toBranch` sorts them. They are joined on the
// ASCII unit separator rather than a comma, so the split stays honest whatever
// a channel is named.
const CHANNEL_NAME_SEPARATOR = "\u001F";

const BRANCH_COLUMNS = ["b.id", "b.project_id", "b.name", "b.is_builtin", "b.created_at"] as const;

/**
 * Base branch projection: the stored columns plus correlated subqueries for the
 * facts a branch is read for — how many published updates it holds, when the
 * last one landed, and which channels serve it. Embedded baselines are patch-base
 * registrations, not published updates, so neither fact sees them. Shared by
 * every read so the `toBranch` mapper always sees an identical row shape.
 */
const selectBranches = (db: Kysely<DB>) =>
  db.selectFrom("branches as b").select((eb) => [
    ...BRANCH_COLUMNS,
    eb
      .selectFrom("updates")
      .whereRef("updates.branch_id", "=", "b.id")
      .where("updates.is_embedded", "=", eb.lit(0))
      .select((count) => count.fn.countAll<number>().as("count"))
      .$asScalar()
      .as("update_count"),
    eb
      .selectFrom("updates")
      .whereRef("updates.branch_id", "=", "b.id")
      .where("updates.is_embedded", "=", eb.lit(0))
      .select((max) => max.fn.max("updates.created_at").as("last"))
      .$asScalar()
      .as("latest_update_at"),
    eb
      .selectFrom("channels as c")
      .where(channelReferencesBranch("c", sql.ref("b.id"), sql.ref("b.project_id")))
      .select(sql<string | null>`group_concat("c"."name", ${CHANNEL_NAME_SEPARATOR})`.as("names"))
      .$asScalar()
      .as("channel_names"),
  ]);

type BranchListQuery = ReturnType<typeof selectBranches>;

type BranchRow = Awaited<ReturnType<BranchListQuery["execute"]>>[number];

const toBranchRecord = (
  row: Pick<BranchRow, "id" | "project_id" | "name" | "is_builtin" | "created_at">,
) =>
  ({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    isBuiltin: row.is_builtin === 1,
    createdAt: row.created_at,
  }) satisfies BranchRecord;

const toBranch = (row: BranchRow) =>
  ({
    ...toBranchRecord(row),
    updateCount: row.update_count,
    channelNames: row.channel_names
      ? row.channel_names
          .split(CHANNEL_NAME_SEPARATOR)
          .toSorted((left, right) => left.localeCompare(right))
      : [],
    latestUpdateAt: row.latest_update_at,
  }) satisfies BranchModel;

/**
 * Apply the primary sort. `name` collates case-insensitively; `updateCount`
 * sorts on the computed alias. The caller adds the `b.id` tie-break.
 */
const orderByPrimary = (
  query: BranchListQuery,
  sort: BranchSortKey,
  order: BranchSortOrder,
): BranchListQuery => {
  if (sort === "name") {
    return query.orderBy("b.name", (ob) => {
      const item = ob.collate("nocase");
      return order === "asc" ? item.asc() : item.desc();
    });
  }
  if (sort === "updateCount") {
    return query.orderBy("update_count", order);
  }
  return query.orderBy("b.created_at", order);
};

export const BranchRepoLive = Layer.succeed(BranchRepo, {
  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      yield* d1RunWithUniqueCheck(
        async () =>
          db
            .insertInto("branches")
            .values({
              id: params.id,
              project_id: params.projectId,
              name: params.name,
              is_builtin: params.isBuiltin ? 1 : 0,
              created_at: params.createdAt,
            })
            .execute(),
        `A branch named "${params.name}" already exists in this project`,
      ).pipe(onMissingParent(new NotFound({ message: "Project not found" })));
    }),

  findByProject: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { projectId, query } = params;
      const countQuery = db.selectFrom("branches as b").where("b.project_id", "=", projectId);
      const pageQuery = selectBranches(db).where("b.project_id", "=", projectId);

      // The optional name search is on BOTH queries so `total` respects it.
      const [[countRow], rows] = yield* d1Batch([
        (query
          ? countQuery.where((eb) => containsText(eb.ref("b.name"), query))
          : countQuery
        ).select((eb) => eb.fn.countAll<number>().as("count")),
        orderByPrimary(
          query ? pageQuery.where((eb) => containsText(eb.ref("b.name"), query)) : pageQuery,
          params.sort,
          params.order,
        )
          .orderBy("b.id", params.order)
          .limit(params.limit)
          .offset(params.offset),
      ]);

      return { items: rows.map(toBranch), total: countRow?.count ?? 0 };
    }),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("branches as b")
          .select(BRANCH_COLUMNS)
          .where("b.id", "=", params.id)
          .executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Branch not found" });
      }

      return toBranchRecord(row);
    }),

  findByIdWithStats: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        selectBranches(db).where("b.id", "=", params.id).executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Branch not found" });
      }

      return toBranch(row);
    }),

  findByProjectAndName: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("branches as b")
          .select(BRANCH_COLUMNS)
          .where("b.project_id", "=", params.projectId)
          .where("b.name", "=", params.name)
          .executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Branch not found" });
      }

      return toBranchRecord(row);
    }),

  updateName: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      yield* d1RunWithUniqueCheck(
        async () =>
          db
            .updateTable("branches")
            .set({ name: params.name })
            .where("id", "=", params.id)
            .execute(),
        `A branch named "${params.name}" already exists in this project`,
      );
    }),

  delete: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      // A channel may not lose its branch, be it the current one or a rollout
      // target. Every statement checks that itself: a rollout target has no
      // foreign key, so a rollout started after a separate check would be left
      // pointing at a deleted branch.
      const unreferenced = (eb: ExpressionBuilder<DB, never>) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("channels")
              .select("channels.id")
              .where(channelReferencesBranch("channels", sql.val(params.id))),
          ),
        );

      // Cascade delete in FK dependency order, atomically (D1 has no
      // interactive transactions — a batch is the only multi-statement atom).
      const [sourcemaps, _assets, _updates, deleted, remaining] = yield* d1Batch([
        db
          .selectFrom("update_sourcemaps")
          .innerJoin("updates", "updates.id", "update_sourcemaps.update_id")
          .select("update_sourcemaps.r2_key")
          .where("updates.branch_id", "=", params.id),
        db
          .deleteFrom("update_assets")
          .where(
            "update_id",
            "in",
            db.selectFrom("updates").select("updates.id").where("branch_id", "=", params.id),
          )
          .where(unreferenced),
        db.deleteFrom("updates").where("branch_id", "=", params.id).where(unreferenced),
        db.deleteFrom("branches").where("id", "=", params.id).where(unreferenced).returning("id"),
        db.selectFrom("branches").select("id").where("id", "=", params.id),
      ]);

      if (remaining.length > 0) {
        return yield* new Conflict({
          message: "Cannot delete branch while channels are linked to it",
        });
      }
      if (deleted.length === 0) {
        return yield* new NotFound({ message: "Branch not found" });
      }
      return { sourcemapR2Keys: sourcemaps.map((row) => row.r2_key) };
    }),
});
