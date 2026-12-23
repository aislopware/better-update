import { Context, Effect, Layer } from "effect";
import { chunk } from "es-toolkit";

import { d1Session } from "../cloudflare/context";
import { D1_IN_PARAM_CHUNK, d1Batch, kyselyDb } from "../cloudflare/db";
import { NotFound } from "../errors";
import { bindForBatch, d1RunWithUniqueCheck } from "./d1-helpers";
import { buildMachineKeyDepartureQueries, droppedMachineKeyIds } from "./org-vault-departure";
import {
  projectColumns,
  projectFilter,
  projectRecordColumns,
  projectWithDefaults,
  sortColumns,
  toProject,
  toProjectRecord,
} from "./projects-sql";

import type { Conflict } from "../errors";
import type { ProjectModel } from "../models";
import type { NewProject } from "./projects-sql";

// ── Port ──────────────────────────────────────────────────────────

export type ProjectSortKey =
  | "lastActivityAt"
  | "name"
  | "createdAt"
  | "branchCount"
  | "channelCount"
  | "updateCount";

export type ProjectSortOrder = "asc" | "desc";

/** List filter over archival state. `"all"` ignores the `archived_at` column. */
export type ProjectListStatus = "active" | "archived" | "all";

/** What a bulk check needs of a project, without the per-project counts. */
export type ProjectSummary = Pick<ProjectModel, "id" | "organizationId" | "name">;

/** A project as stored, without the counts that a read of the project reports. */
export type ProjectRecord = Omit<ProjectModel, "branchCount" | "channelCount" | "updateCount">;

export interface ProjectRepository {
  /**
   * Create a project with its built-in environments, each a branch and a channel
   * that serves it, and optionally its first maintainer. One atomic batch: a
   * failure cannot leave a project without its channels, which a retry could not
   * repair because the slug would be taken.
   */
  readonly insertWithDefaults: (params: NewProject) => Effect.Effect<void, Conflict>;

  readonly findByOrg: (params: {
    readonly organizationId: string;
    readonly query?: string | undefined;
    /** `"active"` (default) hides archived projects; `"archived"` shows only them. */
    readonly status?: ProjectListStatus | undefined;
    /**
     * Server-side access filter (ROLES-CAPABILITIES-SPEC §5a), from
     * `accessibleProjectIds`: `include` keeps only these ids, `exclude` drops
     * them. Bound as ONE json_each parameter, so the D1 100-param ceiling never
     * applies. Omitted = no access filtering (owner/admin).
     */
    readonly idFilter?: {
      readonly mode: "include" | "exclude";
      readonly ids: readonly string[];
    };
    readonly sort: ProjectSortKey;
    readonly order: ProjectSortOrder;
    readonly limit: number;
    readonly offset: number;
  }) => Effect.Effect<{ readonly items: readonly ProjectModel[]; readonly total: number }>;

  readonly findById: (params: { readonly id: string }) => Effect.Effect<ProjectRecord, NotFound>;

  /** With the counts, whose cost grows with every published update. */
  readonly findByIdWithStats: (params: {
    readonly id: string;
  }) => Effect.Effect<ProjectModel, NotFound>;

  /**
   * All project ids. Drives the OTA reaper's per-project patch sweep prefix
   * (`patches/{projectId}/`). Small table; no pagination needed for a daily cron.
   */
  readonly listAllIds: () => Effect.Effect<readonly string[]>;

  readonly findBySlug: (params: {
    readonly organizationId: string;
    readonly slug: string;
  }) => Effect.Effect<ProjectRecord, NotFound>;

  readonly findBySlugWithStats: (params: {
    readonly organizationId: string;
    readonly slug: string;
  }) => Effect.Effect<ProjectModel, NotFound>;

  /** Projects by id, of any organization: the caller checks `organizationId`. */
  readonly findByIds: (params: {
    readonly ids: readonly string[];
  }) => Effect.Effect<ReadonlyMap<string, ProjectSummary>>;

  readonly findOrgIdById: (params: { readonly id: string }) => Effect.Effect<string, NotFound>;

  readonly updateName: (params: {
    readonly id: string;
    readonly name: string;
  }) => Effect.Effect<void>;

  /** Set (or clear, with `null`) the project's logo URL. */
  readonly updateLogoUrl: (params: {
    readonly id: string;
    readonly logoUrl: string | null;
  }) => Effect.Effect<void>;

  /**
   * Delete a project and everything under it. Its robots go with it, so the same
   * batch ends their vault access and flags each vault that held some for
   * rotation. Returns the machine keys that lost a wrap.
   */
  readonly delete: (params: {
    readonly id: string;
    readonly organizationId: string;
  }) => Effect.Effect<{ readonly droppedMachineKeyIds: readonly string[] }>;

  /**
   * The project's `archived_at` timestamp, or `null` when active (or absent).
   * Backs the centralized read-only guard in `auth/policy.ts`; deliberately
   * errorless — a missing row reads as "not archived" and the caller's own
   * lookup surfaces the NotFound.
   */
  readonly findArchivedAt: (params: { readonly id: string }) => Effect.Effect<string | null>;

  /** Set (archive) or clear (unarchive) `archived_at`. Idempotent. */
  readonly setArchived: (params: {
    readonly id: string;
    readonly archivedAt: string | null;
  }) => Effect.Effect<void>;

  readonly bumpLastActivity: (params: {
    readonly projectId: string;
    readonly at: string;
  }) => Effect.Effect<void>;

  readonly bumpLastActivityByBranch: (params: {
    readonly branchId: string;
    readonly at: string;
  }) => Effect.Effect<void>;
}

export class ProjectRepo extends Context.Service<ProjectRepo, ProjectRepository>()(
  "api/ProjectRepo",
) {}

// ── D1 Adapter ────────────────────────────────────────────────────

export const ProjectRepoLive = Layer.succeed(ProjectRepo, {
  insertWithDefaults: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const session = yield* d1Session;

      // Every id is new, so the slug is the only value that can collide.
      yield* d1RunWithUniqueCheck(
        async () => session.batch(bindForBatch(session, projectWithDefaults(db, params))),
        `A project with slug "${params.slug}" already exists`,
      );
    }),

  findByOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const where = projectFilter(
        params.organizationId,
        params.query,
        params.status ?? "active",
        params.idFilter,
      );

      const [[countRow], rows] = yield* d1Batch([
        db
          .selectFrom("projects")
          .where(where)
          .select((eb) => eb.fn.countAll<number>().as("count")),
        db
          .selectFrom("projects")
          .where(where)
          .select(projectColumns)
          .orderBy(sortColumns[params.sort], (ob) => {
            const item = params.sort === "name" ? ob.collate("nocase") : ob;
            return params.order === "asc" ? item.asc() : item.desc();
          })
          .orderBy("projects.id", params.order)
          .limit(params.limit)
          .offset(params.offset),
      ]);

      return { items: rows.map(toProject), total: countRow?.count ?? 0 };
    }),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("projects")
          .select(projectRecordColumns)
          .where("projects.id", "=", params.id)
          .executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Project not found" });
      }

      return toProjectRecord(row);
    }),

  findByIdWithStats: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("projects")
          .select(projectColumns)
          .where("projects.id", "=", params.id)
          .executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Project not found" });
      }

      return toProject(row);
    }),

  listAllIds: () =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db.selectFrom("projects").select("id").execute(),
      );
      return rows.map((row) => row.id);
    }),

  findBySlug: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("projects")
          .select(projectRecordColumns)
          .where("projects.organization_id", "=", params.organizationId)
          .where("projects.slug", "=", params.slug)
          .executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Project not found" });
      }

      return toProjectRecord(row);
    }),

  findBySlugWithStats: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("projects")
          .select(projectColumns)
          .where("projects.organization_id", "=", params.organizationId)
          .where("projects.slug", "=", params.slug)
          .executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Project not found" });
      }

      return toProject(row);
    }),

  findByIds: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.forEach(
        chunk([...params.ids], D1_IN_PARAM_CHUNK),
        (ids) =>
          Effect.promise(async () =>
            db
              .selectFrom("projects")
              .select(["id", "organization_id", "name"])
              .where("id", "in", ids)
              .execute(),
          ),
        { concurrency: "unbounded" },
      );

      return new Map(
        rows
          .flat()
          .map((row) => [
            row.id,
            { id: row.id, organizationId: row.organization_id, name: row.name },
          ]),
      );
    }),

  findOrgIdById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("projects")
          .select("organization_id")
          .where("id", "=", params.id)
          .executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Project not found" });
      }

      return row.organization_id;
    }),

  updateName: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db.updateTable("projects").set({ name: params.name }).where("id", "=", params.id).execute(),
      );
    }),

  updateLogoUrl: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db
          .updateTable("projects")
          .set({ logo_url: params.logoUrl })
          .where("id", "=", params.id)
          .execute(),
      );
    }),

  delete: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      // Bump cache version before deleting channels to invalidate edge caches
      yield* Effect.promise(async () =>
        db
          .updateTable("channels")
          .set((eb) => ({ cache_version: eb("cache_version", "+", 1) }))
          .where("project_id", "=", params.id)
          .execute(),
      );

      // Cascade delete in FK dependency order. The robots go with the project row,
      // so their machine keys have to be resolved and dropped before it.
      const { 2: credentialWraps, 3: envWraps } = yield* d1Batch([
        ...buildMachineKeyDepartureQueries(db, {
          organizationId: params.organizationId,
          now: new Date().toISOString(),
          reason: `project-delete:${params.id}`,
          robotKeyIds: db
            .selectFrom("robot_account")
            .select("user_encryption_key_id")
            .where("project_id", "=", params.id),
        }),
        db
          .deleteFrom("update_assets")
          .where(
            "update_id",
            "in",
            db
              .selectFrom("updates as u")
              .innerJoin("branches as b", "u.branch_id", "b.id")
              .where("b.project_id", "=", params.id)
              .select("u.id"),
          ),
        db
          .deleteFrom("updates")
          .where(
            "branch_id",
            "in",
            db.selectFrom("branches").where("project_id", "=", params.id).select("id"),
          ),
        db.deleteFrom("channels").where("project_id", "=", params.id),
        db.deleteFrom("branches").where("project_id", "=", params.id),
        db.deleteFrom("projects").where("id", "=", params.id),
      ]);
      return { droppedMachineKeyIds: droppedMachineKeyIds(credentialWraps, envWraps) };
    }),

  findArchivedAt: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("projects")
          .select("archived_at")
          .where("id", "=", params.id)
          .executeTakeFirst(),
      );
      if (!row) {
        return null;
      }
      return row.archived_at;
    }),

  setArchived: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db
          .updateTable("projects")
          .set({ archived_at: params.archivedAt })
          .where("id", "=", params.id)
          .execute(),
      );
    }),

  // Guard with `last_activity_at < ?` so out-of-order writes (e.g. backdated
  // Republish) don't regress a more recent activity timestamp.
  bumpLastActivity: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db
          .updateTable("projects")
          .set({ last_activity_at: params.at })
          .where("id", "=", params.projectId)
          .where((eb) =>
            eb.or([eb("last_activity_at", "is", null), eb("last_activity_at", "<", params.at)]),
          )
          .execute(),
      );
    }),

  bumpLastActivityByBranch: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db
          .updateTable("projects")
          .set({ last_activity_at: params.at })
          .where(
            "id",
            "=",
            db.selectFrom("branches").select("project_id").where("id", "=", params.branchId),
          )
          .where((eb) =>
            eb.or([eb("last_activity_at", "is", null), eb("last_activity_at", "<", params.at)]),
          )
          .execute(),
      );
    }),
});
