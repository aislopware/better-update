import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { syncAppleDevices } from "../application/sync-apple-devices";
import { logAudit } from "../audit/logger";
import { assertDeviceAccess, readableAppleTeamRowIds } from "../auth/apple-team-access";
import { CurrentActor } from "../auth/current-actor";
import { assertOrgOwnership } from "../auth/ownership";
import { cloudflareEnv } from "../cloudflare/context";
import { normalizeIdentifier } from "../domain/device";
import { NotFound } from "../errors";
import { toApiDevice, toApiDeviceRegistrationRequest } from "../http/to-api";
import { toApiCrudEffect } from "../http/to-api-effect";
import { toDbNull } from "../lib/nullable";
import { parsePagination } from "../lib/pagination";
import { AppleTeamRepo } from "../repositories/apple-teams";
import { DeviceRegistrationRequestRepo } from "../repositories/device-registration-requests";
import { DeviceRepo } from "../repositories/devices";

import type { DeviceSortKey, DeviceSortOrder } from "../repositories/devices";

const parseDeviceSort = (
  value: string | undefined = "-createdAt",
): { readonly sort: DeviceSortKey; readonly order: DeviceSortOrder } => {
  const order: DeviceSortOrder = value.startsWith("-") ? "desc" : "asc";
  const column = value.startsWith("-") ? value.slice(1) : value;
  switch (column) {
    case "name":
    case "createdAt":
    case "deviceClass": {
      return { sort: column, order };
    }
    default: {
      return { sort: "createdAt", order: "desc" };
    }
  }
};

/**
 * `appleTeamId` in the request body is the *internal* team Id (a better-update
 * UUID), not the Apple Team Identifier string (e.g. `233P57T2L4`). The column is
 * a FK to `apple_teams.id`, so an unresolvable value would otherwise surface as
 * a raw "FOREIGN KEY constraint failed" defect (HTTP 500). Validate up front and
 * translate to a 404 with an actionable hint instead. Cross-org references are
 * also reported as not-found to avoid org enumeration.
 */
const assertAppleTeamInOrg = (appleTeamId: string | null | undefined) =>
  Effect.gen(function* () {
    if (appleTeamId === undefined || appleTeamId === null) {
      return;
    }
    const ctx = yield* CurrentActor;
    const repo = yield* AppleTeamRepo;
    const notFound = new NotFound({
      message: `Apple team "${appleTeamId}" not found. Provide the internal team Id (UUID), not the Apple Team Identifier (e.g. 233P57T2L4).`,
    });
    const team = yield* repo.findById({ id: appleTeamId }).pipe(Effect.mapError(() => notFound));
    if (team.organizationId !== ctx.organizationId) {
      return yield* notFound;
    }
  });

export const DevicesGroupLive = HttpApiBuilder.group(ManagementApi, "devices", (handlers) =>
  handlers
    .handle("register", ({ payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertAppleTeamInOrg(payload.appleTeamId);
          // Devices ride their team's project bindings (spec §1a): create
          // needs Developer on a bound project; team-less devices are
          // admin-only.
          yield* assertDeviceAccess({
            action: "create",
            appleTeamRowId: toDbNull(payload.appleTeamId),
          });
          const ctx = yield* CurrentActor;
          const repo = yield* DeviceRepo;
          const id = crypto.randomUUID();
          const now = new Date().toISOString();
          const identifier = normalizeIdentifier(payload.identifier);

          const device = {
            id,
            organizationId: ctx.organizationId,
            appleTeamId: toDbNull(payload.appleTeamId),
            identifier,
            name: payload.name,
            model: toDbNull(payload.model),
            deviceClass: payload.deviceClass,
            enabled: true,
            appleDevicePortalId: null,
            createdAt: now,
            updatedAt: now,
          };

          yield* repo.insert(device);

          yield* logAudit({
            action: "device.register",
            resourceType: "device",
            resourceId: id,
            metadata: { identifier, deviceClass: payload.deviceClass, name: payload.name },
          });

          return toApiDevice(device);
        }),
      ),
    )
    .handle("list", ({ query }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const ctx = yield* CurrentActor;
          const repo = yield* DeviceRepo;
          const { page, limit, offset } = parsePagination(query);
          const { sort, order } = parseDeviceSort(query.sort);

          // Binding scope (spec §1a): admin tier sees everything; members
          // see only devices of teams bound to a project they can read.
          const readableTeams = yield* readableAppleTeamRowIds;
          const { items, total } = yield* repo.findByOrg({
            organizationId: ctx.organizationId,
            sort,
            order,
            limit,
            offset,
            deviceClass: query.deviceClass,
            appleTeamId: query.appleTeamId,
            appleTeamIdIn: readableTeams === "all" ? undefined : readableTeams,
            query: query.query,
            synced: query.synced === undefined ? undefined : query.synced === "true",
            enabled: query.enabled === undefined ? undefined : query.enabled === "true",
          });

          return { items: items.map(toApiDevice), total, page, limit };
        }),
      ),
    )
    .handle("get", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* DeviceRepo;
          const device = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(device.organizationId, "Device");
          yield* assertDeviceAccess({ action: "read", appleTeamRowId: device.appleTeamId });
          return toApiDevice(device);
        }),
      ),
    )
    .handle("update", ({ params, payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* DeviceRepo;
          const device = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(device.organizationId, "Device");
          yield* assertAppleTeamInOrg(payload.appleTeamId);
          yield* assertDeviceAccess({ action: "update", appleTeamRowId: device.appleTeamId });
          const changesTeam =
            payload.appleTeamId !== undefined && payload.appleTeamId !== device.appleTeamId;
          if (changesTeam) {
            yield* assertDeviceAccess({
              action: "update",
              appleTeamRowId: payload.appleTeamId,
            });
          }

          const now = new Date().toISOString();
          yield* repo.update({
            id: params.id,
            name: payload.name,
            enabled: payload.enabled,
            appleTeamId: payload.appleTeamId,
            updatedAt: now,
          });

          const metadata = compact({
            name: payload.name,
            enabled: payload.enabled,
            appleTeamId: payload.appleTeamId,
          });

          yield* logAudit({
            action: "device.update",
            resourceType: "device",
            resourceId: params.id,
            metadata,
          });

          return toApiDevice({
            ...device,
            name: payload.name === undefined ? device.name : payload.name,
            enabled: payload.enabled === undefined ? device.enabled : payload.enabled,
            appleTeamId:
              payload.appleTeamId === undefined ? device.appleTeamId : payload.appleTeamId,
            appleDevicePortalId: changesTeam ? null : device.appleDevicePortalId,
            updatedAt: now,
          });
        }),
      ),
    )
    .handle("delete", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* DeviceRepo;
          const device = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(device.organizationId, "Device");
          yield* assertDeviceAccess({ action: "delete", appleTeamRowId: device.appleTeamId });
          yield* repo.delete({ id: params.id });

          yield* logAudit({
            action: "device.delete",
            resourceType: "device",
            resourceId: params.id,
            metadata: { identifier: device.identifier },
          });

          return { deleted: 1 };
        }),
      ),
    )
    .handle("syncDevices", ({ payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertAppleTeamInOrg(payload.appleTeamId);
          yield* assertDeviceAccess({ action: "create", appleTeamRowId: payload.appleTeamId });
          const ctx = yield* CurrentActor;

          const result = yield* syncAppleDevices({
            organizationId: ctx.organizationId,
            appleTeamId: payload.appleTeamId,
            devices: payload.devices,
          });

          yield* logAudit({
            action: "device.sync",
            resourceType: "device",
            resourceId: payload.appleTeamId,
            metadata: {
              created: result.created,
              linked: result.linked,
              unchanged: result.unchanged,
            },
          });

          return result;
        }),
      ),
    )
    .handle("createRegistrationRequest", ({ payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertAppleTeamInOrg(payload.appleTeamId);
          yield* assertDeviceAccess({
            action: "create",
            appleTeamRowId: toDbNull(payload.appleTeamId),
          });
          const ctx = yield* CurrentActor;
          const repo = yield* DeviceRegistrationRequestRepo;
          const env = yield* cloudflareEnv;
          const origin = env.PUBLIC_API_URL;

          const id = crypto.randomUUID();
          const now = new Date();
          const ttlHours = payload.ttlHours ?? 24;
          const expiresAt = new Date(now.getTime() + ttlHours * 3_600_000).toISOString();
          const createdByUserId = ctx.userId ?? ctx.actorEmail;

          const model = {
            id,
            organizationId: ctx.organizationId,
            appleTeamId: toDbNull(payload.appleTeamId),
            createdByUserId,
            deviceNameHint: toDbNull(payload.deviceNameHint),
            deviceClassHint: toDbNull(payload.deviceClassHint),
            expiresAt,
            createdAt: now.toISOString(),
          };

          yield* repo.insert(model);

          yield* logAudit({
            action: "device.invite.create",
            resourceType: "device",
            resourceId: id,
            metadata: { expiresAt, ttlHours },
          });

          const url = `${origin}/register-device/${id}`;
          return toApiDeviceRegistrationRequest(
            { ...model, consumedAt: null, consumedDeviceId: null },
            url,
          );
        }),
      ),
    )
    .handle("listRegistrationRequests", ({ query }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const ctx = yield* CurrentActor;
          const repo = yield* DeviceRegistrationRequestRepo;
          const env = yield* cloudflareEnv;
          const origin = env.PUBLIC_API_URL;
          const activeOnly = query.active === "true";

          const items = yield* repo.findByOrg({
            organizationId: ctx.organizationId,
            activeOnly,
            appleTeamId: query.appleTeamId,
            now: new Date().toISOString(),
          });

          // Binding scope (spec §1a): members see only requests for teams
          // they can read; team-less requests stay admin-only.
          const readableTeams = yield* readableAppleTeamRowIds;
          const visible =
            readableTeams === "all"
              ? items
              : items.filter(
                  (item) => item.appleTeamId !== null && readableTeams.includes(item.appleTeamId),
                );

          return {
            items: visible.map((item) =>
              toApiDeviceRegistrationRequest(item, `${origin}/register-device/${item.id}`),
            ),
          };
        }),
      ),
    ),
);
