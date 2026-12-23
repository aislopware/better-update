import { BUILTIN_ENVIRONMENTS } from "@better-update/api";
import { Context, Effect, Layer } from "effect";
import { sql } from "kysely";

import type { Kysely, Selectable, SqlBool } from "kysely";

import { d1Session } from "../cloudflare/context";
import { kyselyDb } from "../cloudflare/db";
import { Conflict, NotFound } from "../errors";
import { bindForBatch, d1RunWithUniqueCheck, d1WithUniqueCheck } from "./d1-helpers";

import type { DB, Environments } from "../db/schema";
import type { EnvironmentModel } from "../models";

// -- Port ------------------------------------------------------------------

export interface EnvironmentRepository {
  /** User-defined environments for an org (built-ins are virtual, added by the handler). */
  readonly listByOrg: (params: {
    readonly organizationId: string;
  }) => Effect.Effect<readonly EnvironmentModel[]>;

  readonly findByName: (params: {
    readonly organizationId: string;
    readonly name: string;
  }) => Effect.Effect<EnvironmentModel, NotFound>;

  readonly insert: (params: {
    readonly id: string;
    readonly organizationId: string;
    readonly name: string;
    readonly createdAt: string;
  }) => Effect.Effect<void, Conflict>;

  /**
   * Rename a user-defined environment, taking its protection along, in one
   * batch. Fails with Conflict, writing nothing, when the new name is taken or
   * when any env var uses the old one: the name is sealed inside every value,
   * so a value cannot follow a rename.
   */
  readonly rename: (params: {
    readonly organizationId: string;
    readonly oldName: string;
    readonly newName: string;
  }) => Effect.Effect<void, Conflict>;

  /** Count env vars (project + global) in the org bound to an environment name. */
  readonly countEnvVarsUsing: (params: {
    readonly organizationId: string;
    readonly name: string;
  }) => Effect.Effect<number>;

  /**
   * Delete a user-defined environment and its protection in one batch, so that a
   * later environment of the same name has to opt in again. Fails with Conflict
   * when any env var uses it, writing nothing, and when it is already gone.
   */
  readonly deleteByName: (params: {
    readonly organizationId: string;
    readonly name: string;
  }) => Effect.Effect<void, Conflict>;
}

export class EnvironmentRepo extends Context.Service<EnvironmentRepo, EnvironmentRepository>()(
  "api/EnvironmentRepo",
) {}

// -- D1 Adapter ------------------------------------------------------------

const ENVIRONMENT_COLUMNS = ["id", "organization_id", "name", "created_at"] as const;

const toEnvironment = (row: Selectable<Environments>) =>
  ({
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    createdAt: row.created_at,
  }) satisfies EnvironmentModel;

/** No env var uses the environment, checked by the write itself: the handler counts earlier. */
const noVarUses = (
  db: Kysely<DB>,
  params: { readonly organizationId: string; readonly name: string },
) =>
  sql<SqlBool>`not exists ${db
    .selectFrom("env_vars")
    .select("env_vars.id")
    .where("env_vars.organization_id", "=", params.organizationId)
    .where("env_vars.environment", "=", params.name)}`;

const BUILTIN_NAMES: ReadonlySet<string> = new Set(BUILTIN_ENVIRONMENTS);

/**
 * `name` as a column value, or NULL when the environment was renamed or deleted
 * since the handler looked it up. Written to a NOT NULL column, the NULL fails the
 * statement and its batch, so nothing is stored under a name that is gone.
 */
export const environmentNameOrNull = (
  db: Kysely<DB>,
  params: { readonly organizationId: string; readonly name: string },
) =>
  BUILTIN_NAMES.has(params.name)
    ? sql<string>`${params.name}`
    : sql<string>`${db
        .selectFrom("environments")
        .select("environments.name")
        .where("environments.organization_id", "=", params.organizationId)
        .where("environments.name", "=", params.name)}`;

export const EnvironmentRepoLive = Layer.succeed(EnvironmentRepo, {
  listByOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("environments")
          .select(ENVIRONMENT_COLUMNS)
          .where("organization_id", "=", params.organizationId)
          .orderBy("name", (ob) => ob.collate("nocase").asc())
          .execute(),
      );
      return rows.map(toEnvironment);
    }),

  findByName: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("environments")
          .select(ENVIRONMENT_COLUMNS)
          .where("organization_id", "=", params.organizationId)
          .where("name", "=", params.name)
          .executeTakeFirst(),
      );
      if (!row) {
        return yield* new NotFound({ message: "Environment not found" });
      }
      return toEnvironment(row);
    }),

  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* d1RunWithUniqueCheck(
        async () =>
          db
            .insertInto("environments")
            .values({
              id: params.id,
              organization_id: params.organizationId,
              name: params.name,
              created_at: params.createdAt,
            })
            .execute(),
        `An environment named "${params.name}" already exists`,
      );
    }),

  rename: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const session = yield* d1Session;

      const unused = noVarUses(db, {
        organizationId: params.organizationId,
        name: params.oldName,
      });

      const stillThere = sql<SqlBool>`exists ${db
        .selectFrom("environments")
        .select("environments.id")
        .where("environments.organization_id", "=", params.organizationId)
        .where("environments.name", "=", params.oldName)}`;

      const renameQuery = db
        .updateTable("environments")
        .set({ name: params.newName })
        .where("organization_id", "=", params.organizationId)
        .where("name", "=", params.oldName)
        .where(unused);
      // OR REPLACE: a protection row left behind at the new name must not abort
      // the batch as if the name were taken. Kysely has no builder for it.
      const moveProtection = sql`
        update or replace "protected_environment"
        set "environment" = ${params.newName}
        where "organization_id" = ${params.organizationId}
          and "environment" = ${params.oldName}
          and ${unused}
          and ${stillThere}`;

      // Protection moves first, while the old name can still be looked up: a row
      // left without its environment must not end up on another one.
      const [, renamed] = yield* d1WithUniqueCheck(
        async () =>
          session.batch(
            bindForBatch(session, [{ compile: () => moveProtection.compile(db) }, renameQuery]),
          ),
        `An environment named "${params.newName}" already exists`,
      );
      if (renamed?.meta.changes !== 1) {
        return yield* new Conflict({
          message: `Environment "${params.oldName}" changed while it was being renamed. Try again.`,
        });
      }
    }),

  countEnvVarsUsing: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const countRow = yield* Effect.promise(async () =>
        db
          .selectFrom("env_vars")
          .where("organization_id", "=", params.organizationId)
          .where("environment", "=", params.name)
          .select((eb) => eb.fn.countAll<number>().as("count"))
          .executeTakeFirstOrThrow(),
      );
      return countRow.count;
    }),

  deleteByName: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const session = yield* d1Session;
      const unused = noVarUses(db, params);
      const [, deleted] = yield* Effect.promise(async () =>
        session.batch(
          bindForBatch(session, [
            db
              .deleteFrom("protected_environment")
              .where("organization_id", "=", params.organizationId)
              .where("environment", "=", params.name)
              .where(unused),
            db
              .deleteFrom("environments")
              .where("organization_id", "=", params.organizationId)
              .where("name", "=", params.name)
              .where(unused),
          ]),
        ),
      );
      if (deleted?.meta.changes !== 1) {
        return yield* new Conflict({
          message: `Environment "${params.name}" changed while it was being deleted. Try again.`,
        });
      }
    }),
});
