import { Effect } from "effect";

import type { Expression, ExpressionBuilder, Kysely, Selectable, SqlBool } from "kysely";

import { NotFound } from "../errors";
import { toDbNull } from "../lib/nullable";
import { containsText, isOneOf } from "./d1-helpers";

import type { DB, EnvVarRevisions } from "../db/schema";
import type { EnvVarModel, EnvVarRevisionModel } from "../env-var-models";
import type { EnvVarEnvironment, EnvVarScope, EnvVarVisibility } from "../models";

// Kysely plumbing for the env var repository — row types, mappers, the shared
// metadata projection, and predicates. Kept beside `env-vars.ts` (which holds the
// port interface + Live adapter) and `env-vars-write-sql.ts` (the write
// statements) so each file stays under the max-lines budget.

/**
 * A client-sealed value revision. `id` is the UUID the CLI bound as the AAD
 * `credentialId` when sealing, so the server stores it as the revision's key.
 */
export interface EnvVarRevisionInput {
  readonly id: string;
  readonly valueCiphertext: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  /** The vault the DEK is wrapped under. Absent means the credentials vault, as on the wire. */
  readonly vaultKind?: "credentials" | "env" | undefined;
}

export type EnvVarListScope = "all" | "project" | "global";

export interface EnvVarListFilters {
  readonly organizationId: string;
  readonly projectId?: string;
  readonly scope: EnvVarListScope;
  readonly environments?: readonly EnvVarEnvironment[];
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
}

/** One env var's active value envelope (for CLI export/build-resolve). */
export interface EnvVarExportRow {
  readonly envVarId: string;
  readonly key: string;
  readonly scope: EnvVarScope;
  readonly environment: EnvVarEnvironment;
  readonly visibility: EnvVarVisibility;
  readonly revisionId: string;
  readonly valueCiphertext: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
}

/** Whose variables: a project's own, or the organization's global ones when `projectId` is null. */
export interface EnvVarOwner {
  readonly organizationId: string;
  readonly projectId: string | null;
}

export interface InsertParams extends EnvVarOwner {
  readonly scope: EnvVarScope;
  readonly environment: EnvVarEnvironment;
  readonly key: string;
  readonly visibility: EnvVarVisibility;
  readonly createdByUserId: string | null;
  readonly revision: EnvVarRevisionInput;
}

/** One variable of a bulk import: its latest value wins over whatever is stored. */
export type EnvVarUpsertEntry = Pick<
  InsertParams,
  "environment" | "key" | "visibility" | "revision"
>;

export interface UpsertManyParams extends EnvVarOwner {
  readonly createdByUserId: string | null;
  /** All sealed alike: one vault check at the head of the batch stands for all of them. */
  readonly entries: readonly EnvVarUpsertEntry[];
}

// Row shape of `selectEnvVarMeta` (the `env_vars` columns plus the two
// scalar-subquery counts), mapped 1:1 by `toModel`.
interface EnvVarMetaRow {
  readonly id: string;
  readonly organization_id: string;
  readonly project_id: string | null;
  readonly scope: EnvVarScope;
  readonly environment: EnvVarEnvironment;
  readonly key: string;
  readonly visibility: EnvVarVisibility;
  readonly current_revision_id: string | null;
  readonly revision_number: number | null;
  readonly revision_count: number;
  readonly label: string | null;
  readonly description: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export const toModel = (row: EnvVarMetaRow): EnvVarModel => ({
  id: row.id,
  organizationId: row.organization_id,
  projectId: row.project_id,
  scope: row.scope,
  environment: row.environment,
  key: row.key,
  visibility: row.visibility,
  currentRevisionId: row.current_revision_id,
  revisionNumber: row.revision_number,
  revisionCount: row.revision_count,
  label: row.label,
  description: row.description,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const toRevisionModel = (row: Selectable<EnvVarRevisions>): EnvVarRevisionModel => ({
  id: row.id,
  envVarId: row.env_var_id,
  organizationId: row.organization_id,
  revisionNumber: row.revision_number,
  valueCiphertext: row.value_ciphertext,
  wrappedDek: row.wrapped_dek,
  vaultVersion: row.vault_version,
  createdByUserId: row.created_by_user_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// The list/detail metadata projection. `revision_number` (of the active
// revision) and the correlated `revision_count` are scalar subqueries so the
// source stays a single `env_vars` table — keeping the list filter's
// expression builder simple. Keys map 1:1 onto `EnvVarMetaRow`/`toModel`.
export const selectEnvVarMeta = (db: Kysely<DB>) =>
  db.selectFrom("env_vars").select((eb) => [
    "env_vars.id",
    "env_vars.organization_id",
    "env_vars.project_id",
    "env_vars.scope",
    "env_vars.environment",
    "env_vars.key",
    "env_vars.visibility",
    "env_vars.current_revision_id",
    "env_vars.created_at",
    "env_vars.updated_at",
    eb
      .selectFrom("env_var_revisions as r")
      .whereRef("r.id", "=", "env_vars.current_revision_id")
      .select("r.revision_number")
      .$asScalar()
      .as("revision_number"),
    eb
      .selectFrom("env_var_revisions as rc")
      .whereRef("rc.env_var_id", "=", "env_vars.id")
      .select((count) => count.fn.countAll<number>().as("count"))
      .$asScalar()
      .as("revision_count"),
    // Non-secret documentation joined per variable (scope + key), shared across
    // environments. Correlated scalar subqueries (same shape as the counts above)
    // match the description row on org + key + project. `IS` treats a NULL
    // project_id (global scope) as equal and, unlike COALESCE, can use the
    // (organization_id, key, project_id) index.
    eb
      .selectFrom("env_var_descriptions as dl")
      .whereRef("dl.organization_id", "=", "env_vars.organization_id")
      .whereRef("dl.key", "=", "env_vars.key")
      .whereRef("dl.project_id", "is", "env_vars.project_id")
      .select("dl.label")
      .$asScalar()
      .as("label"),
    eb
      .selectFrom("env_var_descriptions as dd")
      .whereRef("dd.organization_id", "=", "env_vars.organization_id")
      .whereRef("dd.key", "=", "env_vars.key")
      .whereRef("dd.project_id", "is", "env_vars.project_id")
      .select("dd.description")
      .$asScalar()
      .as("description"),
  ]);

// The revision history projection (every column, mapped 1:1 by `toRevisionModel`).
export const revisionColumns = [
  "id",
  "env_var_id",
  "organization_id",
  "revision_number",
  "value_ciphertext",
  "wrapped_dek",
  "vault_version",
  "created_by_user_id",
  "created_at",
  "updated_at",
] as const;

export type EnvVarPredicate = (eb: ExpressionBuilder<DB, "env_vars">) => Expression<SqlBool>;

/** The rows of one owner. */
export const ownedBy =
  (owner: EnvVarOwner): EnvVarPredicate =>
  (eb) =>
    owner.projectId === null
      ? eb.and([
          eb("env_vars.project_id", "is", null),
          eb("env_vars.organization_id", "=", owner.organizationId),
        ])
      : eb("env_vars.project_id", "=", owner.projectId);

export const envVarWithId =
  (id: string): EnvVarPredicate =>
  (eb) =>
    eb("env_vars.id", "=", id);

/** Fetch the env var metadata model by id, failing `NotFound` if absent. */
export const requireModelById = (db: Kysely<DB>, id: string) =>
  Effect.gen(function* () {
    const row = yield* Effect.promise(async () =>
      selectEnvVarMeta(db).where("env_vars.id", "=", id).executeTakeFirst(),
    );
    if (row === undefined) {
      return yield* new NotFound({ message: "Environment variable not found" });
    }
    return toModel(row);
  });

// -- List filter predicates --------------------------------------------------
// SECURITY: only the search *value* is user-controlled; it is parameterized by
// the query builder / `sql` template, never concatenated.

// Scope predicate: project-only, global-only (org rows with no project), or the
// "all" union (project rows OR org-global rows).
const scopeCondition = (
  eb: ExpressionBuilder<DB, "env_vars">,
  filters: EnvVarListFilters,
): Expression<SqlBool> => {
  const { organizationId, projectId } = filters;
  const globals = ownedBy({ organizationId, projectId: null });
  if (filters.scope === "global") {
    return globals(eb);
  }
  if (projectId) {
    const project = ownedBy({ organizationId, projectId });
    return filters.scope === "project" ? project(eb) : eb.or([project(eb), globals(eb)]);
  }
  // A project scope with no projectId never gets here: `list` returns nothing for it.
  return filters.scope === "project"
    ? eb.and([])
    : eb("env_vars.organization_id", "=", organizationId);
};

const environmentsCondition = (
  eb: ExpressionBuilder<DB, "env_vars">,
  environments: readonly EnvVarEnvironment[] | undefined,
): Expression<SqlBool> | null =>
  environments && environments.length > 0
    ? isOneOf(eb.ref("env_vars.environment"), environments)
    : null;

const searchCondition = (
  eb: ExpressionBuilder<DB, "env_vars">,
  search: string | undefined,
): Expression<SqlBool> | null => {
  const term = search?.trim();
  return term ? containsText(eb.ref("env_vars.key"), term) : null;
};

export const envVarListWhere = (
  eb: ExpressionBuilder<DB, "env_vars">,
  filters: EnvVarListFilters,
): Expression<SqlBool> => {
  const conditions = [
    scopeCondition(eb, filters),
    environmentsCondition(eb, filters.environments),
    searchCondition(eb, filters.search),
  ].filter((condition): condition is Expression<SqlBool> => condition !== null);
  return eb.and(conditions);
};

// -- Non-secret documentation (label/description), keyed per (scope, key) --------

export interface UpsertDescriptionParams {
  readonly organizationId: string;
  readonly scope: EnvVarScope;
  readonly projectId: string | null;
  readonly key: string;
  readonly label?: string | null;
  readonly description?: string | null;
}

export interface EnvVarDescriptionResult {
  readonly scope: EnvVarScope;
  readonly projectId: string | null;
  readonly key: string;
  readonly label: string | null;
  readonly description: string | null;
}

/**
 * Upsert a variable's documentation row (shared across its environments). Project
 * rows key on project_id; global rows on org_id with a NULL project_id, mirroring
 * the env_vars scope split. `label`/`description` are three-state: `undefined`
 * keeps the stored value, `null`/string overwrite.
 */
export const upsertEnvVarDescription = (db: Kysely<DB>, params: UpsertDescriptionParams) =>
  Effect.gen(function* () {
    const now = new Date().toISOString();
    const existing = yield* Effect.promise(async () => {
      const base = db
        .selectFrom("env_var_descriptions")
        .select(["id", "label", "description"])
        .where("key", "=", params.key);
      if (params.scope === "project") {
        return base.where("project_id", "=", params.projectId).executeTakeFirst();
      }
      return base
        .where("project_id", "is", null)
        .where("organization_id", "=", params.organizationId)
        .executeTakeFirst();
    });

    const nextLabel = params.label === undefined ? toDbNull(existing?.label) : params.label;
    const nextDescription =
      params.description === undefined ? toDbNull(existing?.description) : params.description;

    yield* existing === undefined
      ? Effect.promise(async () =>
          db
            .insertInto("env_var_descriptions")
            .values({
              id: crypto.randomUUID(),
              organization_id: params.organizationId,
              project_id: params.projectId,
              scope: params.scope,
              key: params.key,
              label: nextLabel,
              description: nextDescription,
              created_at: now,
              updated_at: now,
            })
            .execute(),
        )
      : Effect.promise(async () =>
          db
            .updateTable("env_var_descriptions")
            .set({ label: nextLabel, description: nextDescription, updated_at: now })
            .where("id", "=", existing.id)
            .execute(),
        );

    return {
      scope: params.scope,
      projectId: params.projectId,
      key: params.key,
      label: nextLabel,
      description: nextDescription,
    } satisfies EnvVarDescriptionResult;
  });
