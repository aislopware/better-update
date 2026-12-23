import { Effect } from "effect";

import type { Expression, Kysely, SqlBool } from "kysely";

import { d1Batch } from "../cloudflare/db";
import { containsText, isOneOf } from "./d1-helpers";
import { selectUpdateRow, toUpdate, updateSortColumns } from "./update-row-mapping";

import type { DB } from "../db/schema";
import type { Platform } from "../models";
import type { UpdateSortKey, UpdateSortOrder } from "./update-row-mapping";

export interface UpdateListParams {
  readonly projectId: string;
  readonly branchId?: readonly string[];
  readonly platform?: Platform;
  readonly runtimeVersion?: string;
  readonly fingerprintHash?: string;
  readonly query?: string;
  // Embedded-baseline rows (is_embedded = 1) are registration records for
  // bsdiff patch bases, not published updates: they are EXCLUDED unless the
  // caller asks for them explicitly (isEmbedded: true lists ONLY baselines).
  readonly isEmbedded?: boolean;
  readonly sort: UpdateSortKey;
  readonly order: UpdateSortOrder;
  readonly limit: number;
  readonly offset: number;
}

// Project-scoped paginated list extracted from updates.ts to keep that adapter
// under the file-length budget. Lives in the repositories/ layer where
// Effect.promise / D1 access is permitted.
export const queryUpdatesByProject = (db: Kysely<DB>, params: UpdateListParams) =>
  Effect.gen(function* () {
    // SECURITY: project scope is enforced by the branch subquery; the optional
    // filters are bound parameters, never interpolated. They are collected into
    // a conditions array applied once (no reassignment) so the query stays a
    // single `const`.
    const filtered = db
      .selectFrom("updates")
      .where("updates.branch_id", "in", (eb) =>
        eb
          .selectFrom("branches")
          .select("branches.id")
          .where("branches.project_id", "=", params.projectId),
      )
      .where((eb) => {
        const conditions: Expression<SqlBool>[] = [
          eb("updates.is_embedded", "=", params.isEmbedded === true ? 1 : 0),
        ];
        if (params.branchId !== undefined && params.branchId.length > 0) {
          conditions.push(isOneOf(eb.ref("updates.branch_id"), params.branchId));
        }
        if (params.platform !== undefined) {
          conditions.push(eb("updates.platform", "=", params.platform));
        }
        if (params.runtimeVersion !== undefined) {
          conditions.push(eb("updates.runtime_version", "=", params.runtimeVersion));
        }
        if (params.fingerprintHash !== undefined) {
          conditions.push(eb("updates.fingerprint_hash", "=", params.fingerprintHash));
        }
        // Lives in the shared `filtered` query so count and page always agree.
        if (params.query) {
          conditions.push(
            eb.or([
              containsText(eb.ref("updates.message"), params.query),
              containsText(eb.ref("updates.git_commit"), params.query),
            ]),
          );
        }
        return eb.and(conditions);
      });

    const direction = params.order === "asc" ? "asc" : "desc";

    // The page is chosen before its columns are computed: the asset size reads
    // every asset of an update, and SQLite would add it up for each skipped row.
    const page = filtered
      .select("updates.id")
      .orderBy(updateSortColumns[params.sort], direction)
      .orderBy("updates.id", direction)
      .limit(params.limit)
      .offset(params.offset);

    const [[countRow], rows] = yield* d1Batch([
      filtered.select((eb) => eb.fn.countAll<number>().as("count")),
      selectUpdateRow(db.selectFrom("updates").where("updates.id", "in", page))
        .orderBy(updateSortColumns[params.sort], direction)
        .orderBy("updates.id", direction),
    ]);

    return { items: rows.map(toUpdate), total: countRow?.count ?? 0 };
  });
