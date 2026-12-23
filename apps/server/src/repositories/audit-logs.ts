import { Context, Effect, Layer } from "effect";

import type { Expression, Kysely, Selectable } from "kysely";

import { kyselyDb } from "../cloudflare/db";
import { encodeCursor } from "../lib/cursor";

import type { AuditLogs, DB } from "../db/schema";
import type { Cursor } from "../lib/cursor";
import type { AuditLogModel, AuditLogResourceType } from "../models";

// -- Port --------------------------------------------------------------------

export interface AuditLogEntry {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly actorId: string | null;
  readonly actorEmail: string;
  readonly action: string;
  readonly resourceType: AuditLogResourceType;
  readonly resourceId: string | null;
  readonly metadata: string | null;
  readonly source: "session" | "robot";
}

export interface AuditLogRepository {
  readonly insert: (params: AuditLogEntry) => Effect.Effect<void>;

  readonly list: (params: {
    readonly organizationId: string;
    readonly projectId?: string | undefined;
    readonly resourceTypes?: readonly AuditLogResourceType[] | undefined;
    readonly from?: string | undefined;
    readonly to?: string | undefined;
    readonly cursor: Cursor | null;
    readonly limit: number;
  }) => Effect.Effect<{
    readonly items: readonly AuditLogModel[];
    readonly nextCursor: string | null;
  }>;
}

export class AuditLogRepo extends Context.Service<AuditLogRepo, AuditLogRepository>()(
  "api/AuditLogRepo",
) {}

// -- D1 Adapter --------------------------------------------------------------

const COLUMNS = [
  "id",
  "organization_id",
  "project_id",
  "actor_id",
  "actor_email",
  "action",
  "resource_type",
  "resource_id",
  "metadata",
  "source",
  "created_at",
] as const;

const toAuditLogModel = (row: Selectable<AuditLogs>): AuditLogModel => ({
  id: row.id,
  organizationId: row.organization_id,
  projectId: row.project_id,
  actorId: row.actor_id,
  actorEmail: row.actor_email,
  action: row.action,
  resourceType: row.resource_type,
  resourceId: row.resource_id,
  metadata: row.metadata,
  source: row.source,
  createdAt: row.created_at,
});

/**
 * The entry of a delete, for the same batch and before it: stored exactly when
 * `target` still finds what is deleted. Written afterwards, it would be missing
 * when the answer to the delete is lost, because a repeat finds nothing to delete.
 */
export const auditDeleteQuery = (
  db: Kysely<DB>,
  entry: AuditLogEntry,
  target: Expression<unknown>,
) =>
  db
    .insertInto("audit_logs")
    .columns([
      "id",
      "organization_id",
      "project_id",
      "actor_id",
      "actor_email",
      "action",
      "resource_type",
      "resource_id",
      "metadata",
      "source",
    ])
    .expression(
      db
        .selectNoFrom((eb) => [
          eb.val(entry.id).as("id"),
          eb.val(entry.organizationId).as("organization_id"),
          eb.val(entry.projectId).as("project_id"),
          eb.val(entry.actorId).as("actor_id"),
          eb.val(entry.actorEmail).as("actor_email"),
          eb.val(entry.action).as("action"),
          eb.val(entry.resourceType).as("resource_type"),
          eb.val(entry.resourceId).as("resource_id"),
          eb.val(entry.metadata).as("metadata"),
          eb.val(entry.source).as("source"),
        ])
        .where((eb) => eb.exists(target)),
    );

export const AuditLogRepoLive = Layer.succeed(AuditLogRepo, {
  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      yield* Effect.promise(async () =>
        db
          .insertInto("audit_logs")
          .values({
            id: params.id,
            organization_id: params.organizationId,
            project_id: params.projectId,
            actor_id: params.actorId,
            actor_email: params.actorEmail,
            action: params.action,
            resource_type: params.resourceType,
            resource_id: params.resourceId,
            metadata: params.metadata,
            source: params.source,
          })
          // A second try after a lost answer finds its own row.
          .onConflict((oc) => oc.column("id").doNothing())
          .execute(),
      );
    }),

  list: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const { projectId, resourceTypes, from, to } = params;
      // One upper bound, the lower of the two: the other one follows from it, and
      // given both, SQLite can seek on `to` and reread every row before the cursor.
      const cursor =
        params.cursor !== null && (!to || params.cursor.createdAt <= to) ? params.cursor : null;

      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("audit_logs")
          .select(COLUMNS)
          .where("organization_id", "=", params.organizationId)
          .$if(Boolean(projectId), (qb) => {
            if (projectId === undefined) {
              return qb;
            }
            return qb.where("project_id", "=", projectId);
          })
          .$if(Boolean(resourceTypes?.length), (qb) => {
            if (resourceTypes === undefined || resourceTypes.length === 0) {
              return qb;
            }
            return qb.where("resource_type", "in", [...resourceTypes]);
          })
          .$if(Boolean(from), (qb) => {
            if (from === undefined) {
              return qb;
            }
            return qb.where("created_at", ">=", from);
          })
          .$if(cursor === null && Boolean(to), (qb) => {
            if (to === undefined) {
              return qb;
            }
            return qb.where("created_at", "<=", to);
          })
          .$if(cursor !== null, (qb) => {
            if (cursor === null) {
              return qb;
            }
            // A row value: SQLite cannot seek an index on `a < x OR (a = x AND b < y)`.
            return qb.where((eb) =>
              eb(eb.refTuple("created_at", "id"), "<", eb.tuple(cursor.createdAt, cursor.id)),
            );
          })
          .orderBy("created_at", "desc")
          .orderBy("id", "desc")
          .limit(params.limit + 1)
          .execute(),
      );

      const hasMore = rows.length > params.limit;
      const trimmed = hasMore ? rows.slice(0, params.limit) : rows;
      const items = trimmed.map(toAuditLogModel);
      const last = items.at(-1);
      const nextCursor =
        hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null;

      return { items, nextCursor };
    }),
});
