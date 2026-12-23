import { Effect } from "effect";
import { sql } from "kysely";

import type { ExpressionBuilder, Kysely } from "kysely";

import { d1Batch } from "../cloudflare/db";
import { toDbNull } from "../lib/nullable";
import { bumpChannelsReachingBranch } from "./channel-cache-version";
import { newerServableUpdates } from "./update-reaper-sql";

import type { DB } from "../db/schema";
import type { LatestTupleParams } from "./update-latest-sql";

export interface RolloutEditParams {
  readonly id: string;
  readonly branchId: string;
  readonly percentage: number;
}

export interface RolloutEditResult {
  /** False when the update is not one whose rollout may change; nothing was written. */
  readonly updated: boolean;
  /** Newest update above this one that some device receives. */
  readonly newerLiveId: string | null;
  /** Newest update above this one, whatever its rollout. */
  readonly newerId: string | null;
}

const isPartial = (percentage: number) => percentage > 0 && percentage < 100;

/**
 * Whether an update's rollout may become `percentage`. The manifest route falls
 * back past reverted rows, so an update under rows at 0% is still what devices
 * receive and has to stay stoppable. A partial percentage is different: below
 * the newest row the route only looks for a fully rolled out update, so a
 * partial one there could end up serving nobody.
 *
 * Decided inside the statement, because a publish can land after any check made
 * before it.
 */
const mayChangeRollout = (percentage: number) => (eb: ExpressionBuilder<DB, "updates">) =>
  eb.and([
    eb("updates.is_embedded", "=", 0),
    eb.not(
      eb.exists(
        newerServableUpdates(eb)
          .select((newer) => newer.lit(1).as("one"))
          .$if(!isPartial(percentage), (qb) => qb.where("newer.rollout_percentage", ">", 0)),
      ),
    ),
  ]);

const newestAbove = (eb: ExpressionBuilder<DB, "updates">) =>
  newerServableUpdates(eb)
    .select("newer.id")
    .orderBy("newer.created_at", "desc")
    .orderBy("newer.id", "desc")
    .limit(1);

export const runUpdateRollout = (
  db: Kysely<DB>,
  params: RolloutEditParams,
): Effect.Effect<RolloutEditResult> =>
  Effect.gen(function* () {
    const mayChange = mayChangeRollout(params.percentage);
    const [updated, , [newer]] = yield* d1Batch([
      db
        .updateTable("updates")
        .set({ rollout_percentage: params.percentage })
        .where("updates.id", "=", params.id)
        .where(mayChange)
        .returning("id"),
      // The condition does not read the row's own percentage, so it still gives
      // the same answer after the statement above.
      bumpChannelsReachingBranch(db, params.branchId).where((eb) =>
        eb.exists(
          eb
            .selectFrom("updates")
            .select(sql.lit(1).as("one"))
            .where("updates.id", "=", params.id)
            .where(mayChange),
        ),
      ),
      db
        .selectFrom("updates")
        .where("updates.id", "=", params.id)
        .select((eb) => [
          newestAbove(eb).where("newer.rollout_percentage", ">", 0).as("live_id"),
          newestAbove(eb).as("any_id"),
        ]),
    ]);
    return {
      updated: updated.length > 0,
      newerLiveId: toDbNull(newer?.live_id),
      newerId: toDbNull(newer?.any_id),
    };
  });

/**
 * Aborts a batch that inserts above an update whose rollout is partial, by
 * writing NULL to a NOT NULL column. The publish checks this first, but a
 * rollout edit does not wait for a publish and can land between the two; the
 * partial update would then serve nobody. Goes before the inserts.
 */
export const activeRolloutGuard = (db: Kysely<DB>, params: LatestTupleParams) =>
  db
    .updateTable("updates")
    .set({ rollout_percentage: sql<number>`NULL` })
    .where("id", "=", (eb) =>
      eb
        .selectFrom("updates")
        .select("id")
        .where("branch_id", "=", params.branchId)
        .where("platform", "=", params.platform)
        .where("runtime_version", "=", params.runtimeVersion)
        .where("is_embedded", "=", 0)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(1),
    )
    .where("rollout_percentage", ">", 0)
    .where("rollout_percentage", "<", 100);

/** Whether the newest update of the tuple is partway through its rollout. */
export const queryHasActiveRollout = (
  db: Kysely<DB>,
  params: LatestTupleParams,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const row = yield* Effect.promise(async () =>
      db
        .selectFrom("updates")
        .select("rollout_percentage")
        .where("branch_id", "=", params.branchId)
        .where("platform", "=", params.platform)
        .where("runtime_version", "=", params.runtimeVersion)
        // An embedded-baseline registration must not mask (or fake) an
        // in-flight rollout of the newest REAL update.
        .where("is_embedded", "=", 0)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(1)
        .executeTakeFirst(),
    );

    return row !== undefined && isPartial(row.rollout_percentage);
  });
