import { compact } from "@better-update/type-guards";
import { sql } from "kysely";

import type { Compilable, Kysely, SqlBool } from "kysely";

import { ownedBy, revisionColumns } from "./env-vars-sql";
import { environmentNameOrNull } from "./environments";

import type { DB } from "../db/schema";
import type { EnvVarScope, EnvVarVisibility } from "../models";
import type {
  EnvVarPredicate,
  EnvVarRevisionInput,
  InsertParams,
  UpsertManyParams,
} from "./env-vars-sql";

// Statement builders for the env var writes. Any batch of these that stores a
// value goes through `runEnvValueWrite`.

// Keep at most this many revisions per env var. Rotation re-wraps every retained
// revision (one DEK each), so the cap bounds the rotation batch; older revisions
// are pruned when a new one is added, and rollback targets the retained window.
const REVISION_HISTORY_CAP = 10;

export const conflictMessage = (scope: EnvVarScope, key: string) =>
  scope === "project"
    ? `Variable "${key}" already exists for this environment in this project`
    : `Variable "${key}" already exists for this environment in this organization`;

export const insertEnvVarStmt = (
  db: Kysely<DB>,
  params: InsertParams & { readonly envVarId: string; readonly now: string },
) =>
  db.insertInto("env_vars").values({
    id: params.envVarId,
    organization_id: params.organizationId,
    project_id: params.projectId,
    scope: params.scope,
    environment: environmentNameOrNull(db, {
      organizationId: params.organizationId,
      name: params.environment,
    }),
    key: params.key,
    visibility: params.visibility,
    current_revision_id: params.revision.id,
    created_at: params.now,
    updated_at: params.now,
  });

/**
 * Append a revision to the variable `target` matches, or to none if it is gone.
 * The number is taken inside the statement: read beforehand, two writers would
 * both take the same one and the second would fail on the unique index.
 */
export const insertRevisionStmt = (
  db: Kysely<DB>,
  params: {
    readonly target: EnvVarPredicate;
    readonly createdByUserId: string | null;
    readonly revision: EnvVarRevisionInput;
    readonly now: string;
  },
) =>
  db
    .insertInto("env_var_revisions")
    .columns(revisionColumns)
    .expression((insert) =>
      insert
        .selectFrom("env_vars")
        .where(params.target)
        .select((eb) => [
          eb.val(params.revision.id).as("id"),
          "env_vars.id as env_var_id",
          "env_vars.organization_id",
          sql<number>`(SELECT COALESCE(MAX("revision_number"), 0) + 1 FROM "env_var_revisions" WHERE "env_var_id" = "env_vars"."id")`.as(
            "revision_number",
          ),
          eb.val(params.revision.valueCiphertext).as("value_ciphertext"),
          eb.val(params.revision.wrappedDek).as("wrapped_dek"),
          eb.val(params.revision.vaultVersion).as("vault_version"),
          eb.val(params.createdByUserId).as("created_by_user_id"),
          eb.val(params.now).as("created_at"),
          eb.val(params.now).as("updated_at"),
        ]),
    );

export const advancePointerStmt = (
  db: Kysely<DB>,
  params: {
    readonly id: string;
    readonly revisionId: string;
    readonly visibility: EnvVarVisibility | undefined;
    readonly now: string;
  },
) =>
  db
    .updateTable("env_vars")
    // `compact` drops `visibility` when undefined, leaving the pointer-only
    // update (current_revision_id + updated_at always present, never empty).
    .set(
      compact({
        current_revision_id: params.revisionId,
        visibility: params.visibility,
        updated_at: params.now,
      }),
    )
    .where("id", "=", params.id);

/** Drop the revisions beyond the cap. Runs after the insert, so the newest number is stored. */
export const pruneStmt = (db: Kysely<DB>, target: EnvVarPredicate) =>
  db
    .deleteFrom("env_var_revisions")
    .where("env_var_id", "in", (eb) =>
      eb.selectFrom("env_vars").select("env_vars.id").where(target),
    )
    .where(
      sql<SqlBool>`"revision_number" <= (SELECT MAX("newest"."revision_number") FROM "env_var_revisions" AS "newest" WHERE "newest"."env_var_id" = "env_var_revisions"."env_var_id") - ${REVISION_HISTORY_CAP}`,
    );

/**
 * Create or update every entry by its (key, environment), not by an id read
 * beforehand: a variable that another writer creates or deletes meanwhile is
 * then updated or created again instead of failing the import.
 */
export const upsertManyStmts = (
  db: Kysely<DB>,
  params: UpsertManyParams & { readonly now: string },
): Compilable[] => {
  const { organizationId, projectId, createdByUserId, now } = params;
  const owned = ownedBy(params);
  return params.entries.flatMap((entry) => {
    const target: EnvVarPredicate = (eb) =>
      eb.and([
        owned(eb),
        eb("env_vars.key", "=", entry.key),
        eb("env_vars.environment", "=", entry.environment),
      ]);
    return [
      insertEnvVarStmt(db, {
        ...entry,
        organizationId,
        projectId,
        scope: projectId === null ? "global" : "project",
        createdByUserId,
        envVarId: crypto.randomUUID(),
        now,
      }).onConflict((conflict) =>
        (projectId === null
          ? conflict
              .columns(["organization_id", "key", "environment"])
              .where("project_id", "is", null)
          : conflict
              .columns(["project_id", "key", "environment"])
              .where("project_id", "is not", null)
        ).doUpdateSet((eb) => ({
          current_revision_id: eb.ref("excluded.current_revision_id"),
          visibility: eb.ref("excluded.visibility"),
          updated_at: eb.ref("excluded.updated_at"),
        })),
      ),
      insertRevisionStmt(db, { target, createdByUserId, revision: entry.revision, now }),
      pruneStmt(db, target),
    ];
  });
};
