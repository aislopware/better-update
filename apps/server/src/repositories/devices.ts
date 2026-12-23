import { compact } from "@better-update/type-guards";
import { Context, Effect, Layer } from "effect";
import { chunk } from "es-toolkit";
import { sql } from "kysely";

import type {
  Expression,
  ExpressionBuilder,
  Insertable,
  NotNull,
  Selectable,
  SqlBool,
} from "kysely";

import { d1Session } from "../cloudflare/context";
import { D1_IN_PARAM_CHUNK, d1Batch, kyselyDb } from "../cloudflare/db";
import { NotFound } from "../errors";
import {
  bindForBatch,
  containsText,
  d1RunWithUniqueCheck,
  d1WithUniqueCheck,
  isOneOf,
  trigramPhrase,
} from "./d1-helpers";

import type { DB } from "../db/schema";
import type { Conflict } from "../errors";
import type { DeviceClass, DeviceModel } from "../models";

export type DeviceSortKey = "name" | "createdAt" | "deviceClass";

export type DeviceSortOrder = "asc" | "desc";

// ── Port ──────────────────────────────────────────────────────────

/** A local device to put on a team under the id Apple knows it by. */
export interface DeviceLink {
  readonly id: string;
  readonly appleTeamId: string;
  readonly appleDevicePortalId: string;
}

export interface DeviceRepository {
  readonly insert: (device: DeviceModel) => Effect.Effect<void, Conflict>;

  readonly findByOrg: (params: {
    readonly organizationId: string;
    readonly sort: DeviceSortKey;
    readonly order: DeviceSortOrder;
    readonly limit: number;
    readonly offset: number;
    readonly deviceClass?: readonly DeviceClass[] | undefined;
    readonly appleTeamId?: readonly string[] | undefined;
    /**
     * Binding scope (GITLAB-RBAC-SPEC §1a): restrict to devices of these
     * Apple team rows (team-less devices excluded). `undefined` = no scope
     * (admin tier). An empty list matches nothing.
     */
    readonly appleTeamIdIn?: readonly string[] | undefined;
    readonly query?: string | undefined;
    /** Apple-portal sync state: true = has a portal id, false = not registered yet. */
    readonly synced?: boolean | undefined;
    readonly enabled?: boolean | undefined;
  }) => Effect.Effect<{ readonly items: readonly DeviceModel[]; readonly total: number }>;

  readonly findAllByOrg: (params: {
    readonly organizationId: string;
    readonly appleTeamId?: string | undefined;
  }) => Effect.Effect<readonly DeviceModel[]>;

  readonly findById: (params: { readonly id: string }) => Effect.Effect<DeviceModel, NotFound>;

  /**
   * Moving a device to another team clears its portal id: that id belongs to
   * the account of the team it leaves.
   */
  readonly update: (params: {
    readonly id: string;
    readonly name?: string | undefined;
    readonly enabled?: boolean | undefined;
    readonly appleTeamId?: string | null | undefined;
    readonly updatedAt: string;
  }) => Effect.Effect<void, Conflict>;

  /**
   * Write the outcome of one Apple portal sync. `created` counts the rows this
   * call added: a device registered since the plan was made is left alone.
   * Atomic per chunk only, but running the sync again completes the rest.
   */
  readonly applySync: (params: {
    readonly inserts: readonly DeviceModel[];
    readonly links: readonly DeviceLink[];
    readonly updatedAt: string;
  }) => Effect.Effect<{ readonly created: number }, Conflict>;

  readonly delete: (params: { readonly id: string }) => Effect.Effect<void>;
}

export class DeviceRepo extends Context.Service<DeviceRepo, DeviceRepository>()("api/DeviceRepo") {}

// ── D1 Adapter ────────────────────────────────────────────────────

// The full `devices` projection. `devices.id` is a TEXT primary key the codegen
// types as nullable, but every query here selects it and the row always carries
// it — the `$narrowType<{ id: NotNull }>()` on each select reflects that, so the
// mapper input intersects a non-null `id`.
type DeviceRow = Selectable<DB["devices"]> & { id: string };

// The list/detail projection, selected from the `devices` source. Keys map
// 1:1 onto the snake_case fields `toDevice` reads.
const deviceColumns = [
  "devices.id",
  "devices.organization_id",
  "devices.apple_team_id",
  "devices.identifier",
  "devices.name",
  "devices.model",
  "devices.device_class",
  "devices.enabled",
  "devices.apple_device_portal_id",
  "devices.created_at",
  "devices.updated_at",
] as const;

// Search predicate: FTS5 MATCH over `devices_fts` for 3+ char queries, a plain
// substring scan on name/identifier for shorter ones the trigram index can't
// tokenize. `null` when there is nothing to filter on. The MATCH subquery must
// stay uncorrelated: `device_id` is UNINDEXED in the FTS table, so correlating
// on it would walk every match of the instance again for each device row.
const searchExpression = (
  eb: ExpressionBuilder<DB, "devices">,
  query: string | undefined,
): Expression<SqlBool> | null => {
  if (query === undefined || query.length === 0) {
    return null;
  }
  const phrase = trigramPhrase(query);
  if (phrase !== null) {
    return eb(
      "devices.id",
      "in",
      eb
        .selectFrom("devices_fts")
        .select("devices_fts.device_id")
        .where(sql<SqlBool>`"devices_fts" MATCH ${phrase}`),
    );
  }
  return eb.or([
    containsText(eb.ref("devices.name"), query),
    containsText(eb.ref("devices.identifier"), query),
  ]);
};

// Binding scope (GITLAB-RBAC-SPEC §1a): `undefined` = admin tier (no scope);
// an empty list matches nothing (a member with zero readable teams).
const teamScopeExpression = (
  eb: ExpressionBuilder<DB, "devices">,
  appleTeamIdIn: readonly string[] | undefined,
): Expression<SqlBool> | null => {
  if (appleTeamIdIn === undefined) {
    return null;
  }
  if (appleTeamIdIn.length === 0) {
    return eb.lit(0);
  }
  return isOneOf(eb.ref("devices.apple_team_id"), appleTeamIdIn);
};

// "Synced" = registered on the Apple Developer Portal (portal id set), the
// same source of truth the dashboard's Apple-sync column reads.
const syncStateExpression = (
  eb: ExpressionBuilder<DB, "devices">,
  synced: boolean | undefined,
): Expression<SqlBool> | null => {
  if (synced === undefined) {
    return null;
  }
  return synced
    ? eb("devices.apple_device_portal_id", "is not", null)
    : eb("devices.apple_device_portal_id", "is", null);
};

// Combine the always-present org scope with the optional class / team / search
// predicates. SECURITY: only the search *value* is user-controlled; it is
// parameterized by `sql`/the query builder, never concatenated.
const deviceFilter =
  (filters: {
    readonly organizationId: string;
    readonly deviceClass: readonly DeviceClass[] | undefined;
    readonly appleTeamId: readonly string[] | undefined;
    readonly appleTeamIdIn: readonly string[] | undefined;
    readonly query: string | undefined;
    readonly synced: boolean | undefined;
    readonly enabled: boolean | undefined;
  }) =>
  (eb: ExpressionBuilder<DB, "devices">): Expression<SqlBool> => {
    const conditions = [
      eb("devices.organization_id", "=", filters.organizationId),
      filters.deviceClass === undefined || filters.deviceClass.length === 0
        ? null
        : eb("devices.device_class", "in", [...filters.deviceClass]),
      filters.appleTeamId === undefined || filters.appleTeamId.length === 0
        ? null
        : isOneOf(eb.ref("devices.apple_team_id"), filters.appleTeamId),
      teamScopeExpression(eb, filters.appleTeamIdIn),
      searchExpression(eb, filters.query),
      syncStateExpression(eb, filters.synced),
      filters.enabled === undefined ? null : eb("devices.enabled", "=", Number(filters.enabled)),
    ].filter((condition): condition is Expression<SqlBool> => condition !== null);
    return eb.and(conditions);
  };

// Sort whitelist → ORDER BY reference. The call site collates `name`
// case-insensitively and adds the trailing `devices.id` tie-break that keeps
// pagination stable.
const sortColumns = {
  name: "devices.name",
  createdAt: "devices.created_at",
  deviceClass: "devices.device_class",
} as const satisfies Record<DeviceSortKey, string>;

const toDevice = (row: DeviceRow): DeviceModel => ({
  id: row.id,
  organizationId: row.organization_id,
  appleTeamId: row.apple_team_id,
  identifier: row.identifier,
  name: row.name,
  model: row.model,
  deviceClass: row.device_class,
  enabled: row.enabled === 1,
  appleDevicePortalId: row.apple_device_portal_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toDeviceRow = (device: DeviceModel): Insertable<DB["devices"]> => ({
  id: device.id,
  organization_id: device.organizationId,
  apple_team_id: device.appleTeamId,
  identifier: device.identifier,
  name: device.name,
  model: device.model,
  device_class: device.deviceClass,
  enabled: device.enabled ? 1 : 0,
  apple_device_portal_id: device.appleDevicePortalId,
  created_at: device.createdAt,
  updated_at: device.updatedAt,
});

const TEAM_CONFLICT = "A device with this identifier is already registered in the target team";

export const DeviceRepoLive = Layer.succeed(DeviceRepo, {
  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* d1RunWithUniqueCheck(
        async () => db.insertInto("devices").values(toDeviceRow(params)).execute(),
        `A device with identifier "${params.identifier}" is already registered`,
      );
    }),

  findByOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const where = deviceFilter({
        organizationId: params.organizationId,
        deviceClass: params.deviceClass,
        appleTeamId: params.appleTeamId,
        appleTeamIdIn: params.appleTeamIdIn,
        query: params.query,
        synced: params.synced,
        enabled: params.enabled,
      });

      const [[countRow], rows] = yield* d1Batch([
        db
          .selectFrom("devices")
          .where(where)
          .select((eb) => eb.fn.countAll<number>().as("count")),
        db
          .selectFrom("devices")
          .where(where)
          .select(deviceColumns)
          .$narrowType<{ id: NotNull }>()
          .orderBy(sortColumns[params.sort], (ob) => {
            const item = params.sort === "name" ? ob.collate("nocase") : ob;
            return params.order === "asc" ? item.asc() : item.desc();
          })
          .orderBy("devices.id", params.order)
          .limit(params.limit)
          .offset(params.offset),
      ]);

      return { items: rows.map(toDevice), total: countRow?.count ?? 0 };
    }),

  findAllByOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("devices")
          .select(deviceColumns)
          .$narrowType<{ id: NotNull }>()
          .where(
            deviceFilter({
              organizationId: params.organizationId,
              deviceClass: undefined,
              appleTeamId: params.appleTeamId === undefined ? undefined : [params.appleTeamId],
              appleTeamIdIn: undefined,
              query: undefined,
              synced: undefined,
              enabled: undefined,
            }),
          )
          .orderBy("devices.created_at", "desc")
          .execute(),
      );
      return rows.map(toDevice);
    }),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("devices")
          .select(deviceColumns)
          .$narrowType<{ id: NotNull }>()
          .where("devices.id", "=", params.id)
          .executeTakeFirst(),
      );
      if (!row) {
        return yield* new NotFound({ message: "Device not found" });
      }
      return toDevice(row);
    }),

  update: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const patch = compact({
        name: params.name,
        enabled: typeof params.enabled === "boolean" ? Number(params.enabled) : undefined,
        apple_team_id: params.appleTeamId,
        apple_device_portal_id:
          params.appleTeamId === undefined
            ? undefined
            : sql<
                string | null
              >`CASE WHEN "apple_team_id" IS ${params.appleTeamId} THEN "apple_device_portal_id" END`,
        updated_at: params.updatedAt,
      });

      yield* d1RunWithUniqueCheck(
        async () => db.updateTable("devices").set(patch).where("id", "=", params.id).execute(),
        TEAM_CONFLICT,
      );
    }),

  applySync: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const session = yield* d1Session;
      const queries = [
        ...params.inserts.map((device) =>
          db
            .insertInto("devices")
            .values(toDeviceRow(device))
            .onConflict((oc) => oc.doNothing())
            .returning("id"),
        ),
        ...params.links.map((link) =>
          db
            .updateTable("devices")
            .set({
              apple_team_id: link.appleTeamId,
              apple_device_portal_id: link.appleDevicePortalId,
              updated_at: params.updatedAt,
            })
            .where("id", "=", link.id),
        ),
      ];
      const results = yield* Effect.forEach(chunk(queries, D1_IN_PARAM_CHUNK), (batch) =>
        d1WithUniqueCheck(async () => session.batch(bindForBatch(session, batch)), TEAM_CONFLICT),
      );
      // Only the inserts return rows.
      return { created: results.flat().flatMap((result) => result.results).length };
    }),

  delete: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db.deleteFrom("devices").where("id", "=", params.id).execute(),
      );
    }),
});
