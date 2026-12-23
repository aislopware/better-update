// SQL projection, predicate, sort and insert builders for projects (extracted from
// projects.ts to keep the repository under the max-lines budget). Pure query
// construction — no I/O.

import { sql } from "kysely";

import type { Compilable, Expression, ExpressionBuilder, Kysely, SqlBool } from "kysely";

import { containsText, trigramPhrase } from "./d1-helpers";

import type { DB } from "../db/schema";
import type { ProjectModel } from "../models";
import type { ProjectListStatus, ProjectRecord, ProjectSortKey } from "./projects";

interface ProjectRecordRow {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  created_at: string;
  last_activity_at: string;
  archived_at: string | null;
  logo_url: string | null;
}

interface ProjectRow extends ProjectRecordRow {
  branch_count: number | null;
  channel_count: number | null;
  update_count: number | null;
}

export const toProjectRecord = (row: ProjectRecordRow) =>
  ({
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    slug: row.slug,
    createdAt: row.created_at,
    lastActivityAt: row.last_activity_at,
    archivedAt: row.archived_at,
    logoUrl: row.logo_url,
  }) satisfies ProjectRecord;

export const toProject = (row: ProjectRow) =>
  ({
    ...toProjectRecord(row),
    // Correlated COUNT subqueries are typed `number | null` by Kysely; coerce to
    // a plain number (a scalar COUNT subquery never actually returns null).
    branchCount: Number(row.branch_count),
    channelCount: Number(row.channel_count),
    updateCount: Number(row.update_count),
  }) satisfies ProjectModel;

export const projectRecordColumns = (eb: ExpressionBuilder<DB, "projects">) =>
  [
    "projects.id",
    "projects.organization_id",
    "projects.name",
    "projects.slug",
    "projects.created_at",
    "projects.archived_at",
    "projects.logo_url",
    eb.fn.coalesce("projects.last_activity_at", "projects.created_at").as("last_activity_at"),
  ] as const;

// The list/detail projection: the stored columns plus three correlated COUNT
// subqueries (branches / channels / published updates per project). The aliases
// match the keys `toProject` reads.
export const projectColumns = (eb: ExpressionBuilder<DB, "projects">) =>
  [
    ...projectRecordColumns(eb),
    eb
      .selectFrom("branches")
      .whereRef("branches.project_id", "=", "projects.id")
      .select((row) => row.fn.countAll<number>().as("count"))
      .as("branch_count"),
    eb
      .selectFrom("channels")
      .whereRef("channels.project_id", "=", "projects.id")
      .select((row) => row.fn.countAll<number>().as("count"))
      .as("channel_count"),
    eb
      .selectFrom("updates")
      .innerJoin("branches", "updates.branch_id", "branches.id")
      .whereRef("branches.project_id", "=", "projects.id")
      .where("updates.is_embedded", "=", eb.lit(0))
      .select((row) => row.fn.countAll<number>().as("count"))
      .as("update_count"),
  ] as const;

// Search predicate: FTS5 MATCH over `projects_fts` for 3+ char queries, a plain
// substring scan for shorter ones the trigram index can't tokenize. `null` when
// there is nothing to filter on. The MATCH subquery must stay uncorrelated:
// `project_id` is UNINDEXED in the FTS table, so correlating on it would walk
// every match of the instance again for each project row.
export const searchExpression = (
  eb: ExpressionBuilder<DB, "projects">,
  query: string | undefined,
): Expression<SqlBool> | null => {
  if (query === undefined || query.length === 0) {
    return null;
  }
  const phrase = trigramPhrase(query);
  if (phrase !== null) {
    return eb(
      "projects.id",
      "in",
      eb
        .selectFrom("projects_fts")
        .select("projects_fts.project_id")
        .where(sql<SqlBool>`"projects_fts" MATCH ${phrase}`),
    );
  }
  return eb.or([
    containsText(eb.ref("projects.name"), query),
    containsText(eb.ref("projects.slug"), query),
  ]);
};

// `"active"` → archived_at IS NULL, `"archived"` → archived_at IS NOT NULL,
// `"all"` → no archival predicate (`null` collapses to "no filter").
const archivedExpression = (
  eb: ExpressionBuilder<DB, "projects">,
  status: ProjectListStatus,
): Expression<SqlBool> | null => {
  if (status === "active") {
    return eb("projects.archived_at", "is", null);
  }
  if (status === "archived") {
    return eb("projects.archived_at", "is not", null);
  }
  return null;
};

export interface ProjectIdFilter {
  readonly mode: "include" | "exclude";
  readonly ids: readonly string[];
}

// Access filter as a single-parameter json_each membership test — immune to the
// D1 bound-parameter ceiling regardless of how many project ids a grant covers.
const idFilterExpression = (filter: ProjectIdFilter | undefined): Expression<SqlBool> | null => {
  if (filter === undefined) {
    return null;
  }
  const ids = JSON.stringify(filter.ids);
  return filter.mode === "include"
    ? sql<SqlBool>`"projects"."id" IN (SELECT "value" FROM json_each(${ids}))`
    : sql<SqlBool>`"projects"."id" NOT IN (SELECT "value" FROM json_each(${ids}))`;
};

export const projectFilter =
  (
    organizationId: string,
    query: string | undefined,
    status: ProjectListStatus,
    idFilter: ProjectIdFilter | undefined,
  ) =>
  (eb: ExpressionBuilder<DB, "projects">): Expression<SqlBool> => {
    const orgFilter = eb("projects.organization_id", "=", organizationId);
    const conditions = [
      orgFilter,
      searchExpression(eb, query),
      archivedExpression(eb, status),
      idFilterExpression(idFilter),
    ];
    return eb.and(conditions.filter((condition) => condition !== null));
  };

// Sort whitelist → ORDER BY reference; the count keys reference the computed
// output aliases. The call site collates `name` case-insensitively and adds the
// trailing `projects.id` tie-break that keeps pagination stable.
export const sortColumns = {
  name: "projects.name",
  lastActivityAt: "projects.last_activity_at",
  createdAt: "projects.created_at",
  branchCount: "branch_count",
  channelCount: "channel_count",
  updateCount: "update_count",
} as const satisfies Record<ProjectSortKey, string>;

export interface NewProject {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly slug: string;
  readonly createdAt: string;
  readonly maintainerMemberId: string | null;
  readonly environments: readonly {
    readonly name: string;
    readonly branchId: string;
    readonly channelId: string;
  }[];
}

/**
 * One millisecond apart, in list order: channel and branch lists sort by creation
 * time, and the console preselects the newest channel, which must be the last one.
 */
const defaultCreatedAt = (projectCreatedAt: string, index: number): string =>
  new Date(Date.parse(projectCreatedAt) + index).toISOString();

/** The inserts of a new project, in foreign key order. */
export const projectWithDefaults = (db: Kysely<DB>, params: NewProject): readonly Compilable[] => [
  db.insertInto("projects").values({
    id: params.id,
    organization_id: params.organizationId,
    name: params.name,
    slug: params.slug,
    created_at: params.createdAt,
    last_activity_at: params.createdAt,
  }),
  ...(params.maintainerMemberId === null
    ? []
    : [
        db.insertInto("project_member").values({
          id: crypto.randomUUID(),
          organization_id: params.organizationId,
          project_id: params.id,
          principal_type: "member",
          principal_id: params.maintainerMemberId,
          role: "maintainer",
          created_at: params.createdAt,
        }),
      ]),
  ...params.environments.flatMap((environment, index) => [
    db.insertInto("branches").values({
      id: environment.branchId,
      project_id: params.id,
      name: environment.name,
      is_builtin: 1,
      created_at: defaultCreatedAt(params.createdAt, index),
    }),
    db.insertInto("channels").values({
      id: environment.channelId,
      project_id: params.id,
      name: environment.name,
      branch_id: environment.branchId,
      branch_mapping_json: null,
      cache_version: 0,
      is_paused: 0,
      is_builtin: 1,
      created_at: defaultCreatedAt(params.createdAt, index),
    }),
  ]),
];
