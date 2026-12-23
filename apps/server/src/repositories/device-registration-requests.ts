import { Context, Effect, Layer } from "effect";
import { sql } from "kysely";

import type { Selectable, SqlBool } from "kysely";

import { d1Batch, kyselyDb } from "../cloudflare/db";
import { NotFound } from "../errors";

import type { DeviceRegistrationRequests } from "../db/schema";
import type { DeviceClass, DeviceRegistrationRequestModel } from "../models";

// ── Port ──────────────────────────────────────────────────────────

export interface DeviceRegistrationRequestRepository {
  readonly insert: (params: {
    readonly id: string;
    readonly organizationId: string;
    readonly appleTeamId: string | null;
    readonly createdByUserId: string;
    readonly deviceNameHint: string | null;
    readonly deviceClassHint: DeviceClass | null;
    readonly expiresAt: string;
    readonly createdAt: string;
  }) => Effect.Effect<void>;

  readonly findById: (params: {
    readonly id: string;
  }) => Effect.Effect<DeviceRegistrationRequestModel, NotFound>;

  readonly findByOrg: (params: {
    readonly organizationId: string;
    readonly activeOnly: boolean;
    readonly appleTeamId?: string | undefined;
    readonly now: string;
  }) => Effect.Effect<readonly DeviceRegistrationRequestModel[]>;

  /**
   * Spend a one-time request on the device with this identifier, adding it to
   * the request's organization and team unless it is already there. `true` when
   * the request belongs to this device, also if an earlier call spent it, so a
   * callback the device sends twice succeeds twice. `false` when another device
   * already used it.
   */
  readonly consumeForDevice: (params: {
    readonly id: string;
    readonly device: {
      readonly id: string;
      readonly identifier: string;
      readonly name: string;
      readonly model: string | null;
      readonly deviceClass: DeviceClass;
    };
    readonly now: string;
  }) => Effect.Effect<boolean>;
}

export class DeviceRegistrationRequestRepo extends Context.Service<
  DeviceRegistrationRequestRepo,
  DeviceRegistrationRequestRepository
>()("api/DeviceRegistrationRequestRepo") {}

// ── D1 Adapter ────────────────────────────────────────────────────

const COLUMNS = [
  "id",
  "organization_id",
  "apple_team_id",
  "created_by_user_id",
  "device_name_hint",
  "device_class_hint",
  "expires_at",
  "consumed_at",
  "consumed_device_id",
  "created_at",
] as const;

const toModel = (row: Selectable<DeviceRegistrationRequests>): DeviceRegistrationRequestModel => ({
  id: row.id,
  organizationId: row.organization_id,
  appleTeamId: row.apple_team_id,
  createdByUserId: row.created_by_user_id,
  deviceNameHint: row.device_name_hint,
  deviceClassHint: row.device_class_hint,
  expiresAt: row.expires_at,
  consumedAt: row.consumed_at,
  consumedDeviceId: row.consumed_device_id,
  createdAt: row.created_at,
});

export const DeviceRegistrationRequestRepoLive = Layer.succeed(DeviceRegistrationRequestRepo, {
  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db
          .insertInto("device_registration_requests")
          .values({
            id: params.id,
            organization_id: params.organizationId,
            apple_team_id: params.appleTeamId,
            created_by_user_id: params.createdByUserId,
            device_name_hint: params.deviceNameHint,
            device_class_hint: params.deviceClassHint,
            expires_at: params.expiresAt,
            created_at: params.createdAt,
          })
          .execute(),
      );
    }),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("device_registration_requests")
          .select(COLUMNS)
          .where("id", "=", params.id)
          .executeTakeFirst(),
      );
      if (row === undefined) {
        return yield* new NotFound({ message: "Registration request not found" });
      }
      return toModel(row);
    }),

  findByOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { appleTeamId } = params;
      const query = db
        .selectFrom("device_registration_requests")
        .select(COLUMNS)
        .where("organization_id", "=", params.organizationId)
        .$if(params.activeOnly, (qb) =>
          qb.where("consumed_at", "is", null).where("expires_at", ">", params.now),
        )
        .where((eb) =>
          appleTeamId === undefined ? eb.and([]) : eb("apple_team_id", "=", appleTeamId),
        );

      const rows = yield* Effect.promise(async () => query.orderBy("created_at", "desc").execute());
      return rows.map(toModel);
    }),

  consumeForDevice: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { device } = params;

      // One atomic batch: two devices posting at once cannot both pass a check
      // made before the write, and a failed insert does not burn the request.
      const [_inserted, _spent, [owner]] = yield* d1Batch([
        db
          .insertInto("devices")
          .columns([
            "id",
            "organization_id",
            "apple_team_id",
            "identifier",
            "name",
            "model",
            "device_class",
            "enabled",
            "created_at",
            "updated_at",
          ])
          .expression((eb) =>
            eb
              .selectFrom("device_registration_requests")
              .select([
                eb.val(device.id).as("id"),
                "organization_id",
                "apple_team_id",
                eb.val(device.identifier).as("identifier"),
                eb.val(device.name).as("name"),
                eb.val(device.model).as("model"),
                eb.val(device.deviceClass).as("device_class"),
                eb.val(1).as("enabled"),
                eb.val(params.now).as("created_at"),
                eb.val(params.now).as("updated_at"),
              ])
              .where("id", "=", params.id)
              .where("consumed_at", "is", null),
          )
          .onConflict((oc) => oc.doNothing()),
        db
          .updateTable("device_registration_requests")
          .set((eb) => ({
            consumed_at: params.now,
            consumed_device_id: eb
              .selectFrom("devices")
              .select("devices.id")
              .whereRef(
                "devices.organization_id",
                "=",
                "device_registration_requests.organization_id",
              )
              .where(
                sql<SqlBool>`coalesce("devices"."apple_team_id", '') = coalesce("device_registration_requests"."apple_team_id", '')`,
              )
              .where("devices.identifier", "=", device.identifier),
          }))
          .where("id", "=", params.id)
          .where("consumed_at", "is", null),
        db
          .selectFrom("device_registration_requests")
          .innerJoin("devices", "devices.id", "device_registration_requests.consumed_device_id")
          .select("devices.identifier")
          .where("device_registration_requests.id", "=", params.id),
      ]);

      return owner?.identifier === device.identifier;
    }),
});
