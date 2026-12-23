import { toOptional } from "@better-update/type-guards";
import { Context, Effect, Layer } from "effect";
import { chunk } from "es-toolkit";
import { sql } from "kysely";

import type {
  Expression,
  ExpressionBuilder,
  Kysely,
  Selectable,
  SelectQueryBuilder,
  SqlBool,
} from "kysely";

import { D1_IN_PARAM_CHUNK, d1Batch, kyselyDb } from "../cloudflare/db";
import { extractNewBranchId, extractReachableBranchIds } from "../domain/branch-mapping";
import { Conflict, NotFound } from "../errors";
import { channelReferencesBranch } from "./channels-sql";
import { containsText, d1RunWithUniqueCheck, onMissingParent } from "./d1-helpers";

import type { Channels, DB } from "../db/schema";
import type { ChannelModel } from "../models";

// -- Port ------------------------------------------------------------------

export type ChannelSortKey = "name" | "createdAt";

export type ChannelSortOrder = "asc" | "desc";

export interface ChannelRepository {
  readonly insert: (params: {
    readonly projectId: string;
    readonly name: string;
    readonly branchId: string;
    readonly isBuiltin?: boolean;
  }) => Effect.Effect<ChannelModel, Conflict | NotFound>;

  readonly findByProject: (params: {
    readonly projectId: string;
    readonly query?: string | undefined;
    /** Restrict to channels whose linked (default) branch is this branch. */
    readonly branchId?: string | undefined;
    readonly sort: ChannelSortKey;
    readonly order: ChannelSortOrder;
    readonly limit: number;
    readonly offset: number;
  }) => Effect.Effect<{ readonly items: readonly ChannelModel[]; readonly total: number }>;

  readonly findById: (params: { readonly id: string }) => Effect.Effect<ChannelModel, NotFound>;

  readonly findByProjectAndName: (params: {
    readonly projectId: string;
    readonly name: string;
  }) => Effect.Effect<ChannelModel, NotFound>;

  /**
   * Names of all channels that reach a branch, as their branch or as a rollout
   * target, sorted by name.
   */
  readonly listNamesReachingBranch: (params: {
    readonly branchId: string;
  }) => Effect.Effect<readonly string[]>;

  /**
   * Point a channel at `branchId` and set (or, with `null`, end) its branch
   * rollout. Fails with `Conflict` and writes nothing when the channel's branch
   * or mapping is no longer the one in `current`, which the caller decided on:
   * a late percentage change would otherwise bring back a rollout that somebody
   * has just reverted. A mapping has no foreign key, so a branch that becomes
   * reachable here is named in `newBranchId` and must still exist.
   */
  readonly setRouting: (params: {
    readonly current: Pick<ChannelModel, "id" | "branchId" | "branchMappingJson">;
    readonly branchId: string;
    readonly branchMappingJson: string | null;
    readonly newBranchId?: string;
  }) => Effect.Effect<void, Conflict>;

  readonly setPaused: (params: {
    readonly id: string;
    readonly isPaused: boolean;
  }) => Effect.Effect<void>;

  readonly delete: (params: { readonly id: string }) => Effect.Effect<void>;

  /**
   * Union of every branch a project's channels can currently serve: each
   * channel's `branch_id` PLUS every reachable branch in its
   * `branch_mapping_json` (gradual rollout targets). The OTA reaper uses this to
   * protect channel-current / reachable-branch updates from reaping.
   */
  readonly listReachableBranchIdsByProject: (params: {
    readonly projectId: string;
  }) => Effect.Effect<readonly string[]>;
}

export class ChannelRepo extends Context.Service<ChannelRepo, ChannelRepository>()(
  "api/ChannelRepo",
) {}

// -- D1 Adapter ------------------------------------------------------------

const CHANNEL_COLUMNS = [
  "id",
  "project_id",
  "name",
  "branch_id",
  "branch_mapping_json",
  "cache_version",
  "is_paused",
  "is_builtin",
  "created_at",
] as const;

// List filter: project scope plus an optional linked-branch match and an
// optional substring match on the channel name. Shared by the count and page
// queries so `total` respects every filter.
const channelFilter =
  (params: {
    readonly projectId: string;
    readonly query?: string | undefined;
    readonly branchId?: string | undefined;
  }) =>
  (eb: ExpressionBuilder<DB, "channels">): Expression<SqlBool> =>
    eb.and([
      eb("project_id", "=", params.projectId),
      ...(params.branchId ? [eb("branch_id", "=", params.branchId)] : []),
      ...(params.query ? [containsText(eb.ref("name"), params.query)] : []),
    ]);

// Read rows carry the linked branch's name via a correlated subselect so API
// consumers never need a separate branches fetch to label channels. NULL only
// if the branch row vanished mid-read (FK normally guarantees presence).
const withBranchName = <Output>(qb: SelectQueryBuilder<DB, "channels", Output>) =>
  qb
    .select(CHANNEL_COLUMNS)
    .select((eb) =>
      eb
        .selectFrom("branches")
        .whereRef("branches.id", "=", "channels.branch_id")
        .select("branches.name")
        .as("branch_name"),
    );

const toChannel = (row: Selectable<Channels> & { readonly branch_name: string | null }) =>
  ({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    branchId: row.branch_id,
    branchName: toOptional(row.branch_name),
    branchMappingJson: row.branch_mapping_json,
    cacheVersion: row.cache_version,
    isPaused: row.is_paused === 1,
    isBuiltin: row.is_builtin === 1,
    createdAt: row.created_at,
  }) satisfies ChannelModel;

/**
 * Resolve the rollout-target branch name for channels with an active branch
 * mapping. Active rollouts are rare, so this usually short-circuits without a
 * query; otherwise one chunked IN lookup covers the whole page.
 */
const withRolloutTargetNames = (
  db: Kysely<DB>,
  channels: readonly ChannelModel[],
): Effect.Effect<readonly ChannelModel[]> =>
  Effect.gen(function* () {
    const targetByChannel = new Map(
      channels.flatMap((channel) => {
        if (channel.branchMappingJson === null) {
          return [];
        }
        const targetId = extractNewBranchId(channel.branchMappingJson);
        return targetId === null ? [] : [[channel.id, targetId] as const];
      }),
    );
    if (targetByChannel.size === 0) {
      return channels;
    }

    const uniqueTargetIds = [...new Set(targetByChannel.values())];
    const rowGroups = yield* Effect.forEach(chunk(uniqueTargetIds, D1_IN_PARAM_CHUNK), (ids) =>
      Effect.promise(async () =>
        db.selectFrom("branches").select(["id", "name"]).where("id", "in", ids).execute(),
      ),
    );
    const nameById = new Map(rowGroups.flat().map((row) => [row.id, row.name]));

    return channels.map((channel) => {
      const targetId = targetByChannel.get(channel.id);
      const name = targetId === undefined ? undefined : nameById.get(targetId);
      return name === undefined ? channel : { ...channel, rolloutTargetBranchName: name };
    });
  });

export const ChannelRepoLive = Layer.succeed(ChannelRepo, {
  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const id = crypto.randomUUID();
      const now = new Date().toISOString();

      yield* d1RunWithUniqueCheck(
        async () =>
          db
            .insertInto("channels")
            .values({
              id,
              project_id: params.projectId,
              name: params.name,
              branch_id: params.branchId,
              branch_mapping_json: null,
              cache_version: 0,
              is_paused: 0,
              is_builtin: params.isBuiltin ? 1 : 0,
              created_at: now,
            })
            .execute(),
        `A channel named "${params.name}" already exists in this project`,
      ).pipe(onMissingParent(new NotFound({ message: "Branch not found" })));

      return {
        id,
        projectId: params.projectId,
        name: params.name,
        branchId: params.branchId,
        branchMappingJson: null,
        cacheVersion: 0,
        isPaused: false,
        isBuiltin: params.isBuiltin ?? false,
        createdAt: now,
      } satisfies ChannelModel;
    }),

  findByProject: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const where = channelFilter(params);

      const direction = params.order === "asc" ? "asc" : "desc";

      const [[countRow], rows] = yield* d1Batch([
        db
          .selectFrom("channels")
          .where(where)
          .select((eb) => eb.fn.countAll<number>().as("count")),
        withBranchName(db.selectFrom("channels"))
          .where(where)
          .orderBy(params.sort === "name" ? "name" : "created_at", (ob) => {
            const item = params.sort === "name" ? ob.collate("nocase") : ob;
            return direction === "asc" ? item.asc() : item.desc();
          })
          .orderBy("id", direction)
          .limit(params.limit)
          .offset(params.offset),
      ]);

      const items = yield* withRolloutTargetNames(db, rows.map(toChannel));
      return { items, total: countRow?.count ?? 0 };
    }),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        withBranchName(db.selectFrom("channels")).where("id", "=", params.id).executeTakeFirst(),
      );

      if (row === undefined) {
        return yield* new NotFound({ message: "Channel not found" });
      }

      const [channel] = yield* withRolloutTargetNames(db, [toChannel(row)]);
      return channel ?? toChannel(row);
    }),

  findByProjectAndName: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        withBranchName(db.selectFrom("channels"))
          .where("project_id", "=", params.projectId)
          .where("name", "=", params.name)
          .executeTakeFirst(),
      );

      if (row === undefined) {
        return yield* new NotFound({ message: "Channel not found" });
      }

      return toChannel(row);
    }),

  listNamesReachingBranch: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("channels")
          .select("name")
          .where(channelReferencesBranch("channels", sql.val(params.branchId)))
          .orderBy("name")
          .execute(),
      );

      return rows.map((row) => row.name);
    }),

  setRouting: ({ current, branchId, branchMappingJson, newBranchId }) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const written = yield* Effect.promise(async () =>
        db
          .updateTable("channels")
          .set((eb) => ({
            branch_id: branchId,
            branch_mapping_json: branchMappingJson,
            cache_version: eb("cache_version", "+", 1),
          }))
          .where((eb) =>
            eb.and([
              eb("id", "=", current.id),
              eb("branch_id", "=", current.branchId),
              eb("branch_mapping_json", "is", current.branchMappingJson),
              ...(newBranchId === undefined
                ? []
                : [
                    eb.exists(
                      eb
                        .selectFrom("branches")
                        .select("branches.id")
                        .where("branches.id", "=", newBranchId),
                    ),
                  ]),
            ]),
          )
          .returning("id")
          .executeTakeFirst(),
      );

      if (written === undefined) {
        return yield* new Conflict({
          message:
            "The channel or its target branch was changed by someone else in the meantime. Nothing was changed here: check the channel and try again.",
        });
      }
    }),

  setPaused: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      yield* Effect.promise(async () =>
        db
          .updateTable("channels")
          .set((eb) => ({
            is_paused: params.isPaused ? 1 : 0,
            cache_version: eb("cache_version", "+", 1),
          }))
          .where("id", "=", params.id)
          .execute(),
      );
    }),

  listReachableBranchIdsByProject: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("channels")
          .select(["branch_id", "branch_mapping_json"])
          .where("project_id", "=", params.projectId)
          .execute(),
      );

      const currentBranchIds = rows.map((row) => row.branch_id);
      const reachableBranchIds = rows.flatMap((row) =>
        row.branch_mapping_json === null ? [] : extractReachableBranchIds(row.branch_mapping_json),
      );
      return [...new Set([...currentBranchIds, ...reachableBranchIds])];
    }),

  delete: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      yield* Effect.promise(async () =>
        db.deleteFrom("channels").where("id", "=", params.id).execute(),
      );
    }),
});
