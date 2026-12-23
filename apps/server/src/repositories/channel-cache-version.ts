import { sql } from "kysely";

import type { Kysely } from "kysely";

import { channelReferencesBranch } from "./channels-sql";

import type { DB } from "../db/schema";

/**
 * Raise `cache_version` of every channel that reaches a branch, directly or as a
 * gradual-rollout target. A cached manifest lives for a day under the old
 * version, so this statement belongs in the same batch as the write that changes
 * what the branch serves: neither may commit without the other.
 */
export const bumpChannelsReachingBranch = (db: Kysely<DB>, branchId: string) =>
  db
    .updateTable("channels")
    .set((eb) => ({ cache_version: eb("cache_version", "+", 1) }))
    .where(channelReferencesBranch("channels", sql.val(branchId)));
