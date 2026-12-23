import { env } from "cloudflare:workers";

import {
  DeviceRegistrationRequestRepo,
  DeviceRegistrationRequestRepoLive,
} from "../../../src/repositories/device-registration-requests";
import { runWithLayerAndEnv } from "../../helpers/runtime";

const ORG = "drr-org";
const TEAM = "drr-team";
const NOW = "2026-02-01T00:00:00Z";

const insertRequest = async (id: string, appleTeamId: string | null = TEAM) =>
  runWithLayerAndEnv(
    DeviceRegistrationRequestRepo.use((repo) =>
      repo.insert({
        id,
        organizationId: ORG,
        appleTeamId,
        createdByUserId: "user-1",
        deviceNameHint: null,
        deviceClassHint: null,
        expiresAt: "2026-02-02T00:00:00Z",
        createdAt: NOW,
      }),
    ),
    DeviceRegistrationRequestRepoLive,
    env,
  );

const consume = async (id: string, identifier: string) =>
  runWithLayerAndEnv(
    DeviceRegistrationRequestRepo.use((repo) =>
      repo.consumeForDevice({
        id,
        device: {
          id: crypto.randomUUID(),
          identifier,
          name: "Phone",
          model: "iPhone14,2",
          deviceClass: "IPHONE",
        },
        now: NOW,
      }),
    ),
    DeviceRegistrationRequestRepoLive,
    env,
  );

const devicesWith = async (...identifiers: readonly string[]) => {
  const { results } = await env.DB.prepare(
    `SELECT "id", "identifier", "apple_team_id" FROM "devices" WHERE "organization_id" = ? AND "identifier" IN (${identifiers.map(() => "?").join(",")})`,
  )
    .bind(ORG, ...identifiers)
    .all<{ id: string; identifier: string; apple_team_id: string | null }>();
  return results;
};

const consumedDeviceId = async (id: string) =>
  env.DB.prepare(
    `SELECT "consumed_device_id" FROM "device_registration_requests" WHERE "id" = ? AND "consumed_at" IS NOT NULL`,
  )
    .bind(id)
    .first<string>("consumed_device_id");

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
    ).bind(ORG, "Org", ORG, NOW),
    env.DB.prepare(
      `INSERT INTO "apple_teams" ("id", "organization_id", "apple_team_id", "apple_team_type", "created_at", "updated_at") VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(TEAM, ORG, "ABCDE12345", "COMPANY_ORGANIZATION", NOW, NOW),
  ]);
});

describe("DeviceRegistrationRequestRepo — D1 integration", () => {
  it("adds the device to the request's team and spends the request", async () => {
    await insertRequest("req-new");

    await expect(consume("req-new", "udid-new")).resolves.toBe(true);

    const [device] = await devicesWith("udid-new");
    expect(device).toMatchObject({ apple_team_id: TEAM });
    await expect(consumedDeviceId("req-new")).resolves.toBe(device?.id);
  });

  it("succeeds twice for one device posting twice at once", async () => {
    await insertRequest("req-twice");

    await expect(
      Promise.all([consume("req-twice", "udid-twice"), consume("req-twice", "udid-twice")]),
    ).resolves.toStrictEqual([true, true]);
    await expect(devicesWith("udid-twice")).resolves.toHaveLength(1);
  });

  it("registers one of two devices racing for the same request", async () => {
    await insertRequest("req-race");

    const results = await Promise.all([
      consume("req-race", "udid-race-a"),
      consume("req-race", "udid-race-b"),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await expect(devicesWith("udid-race-a", "udid-race-b")).resolves.toHaveLength(1);
  });

  it("reuses the row of a device the team already has", async () => {
    await insertRequest("req-first");
    await insertRequest("req-second");
    await consume("req-first", "udid-known");

    await expect(consume("req-second", "udid-known")).resolves.toBe(true);

    const devices = await devicesWith("udid-known");
    expect(devices).toHaveLength(1);
    await expect(consumedDeviceId("req-second")).resolves.toBe(devices[0]?.id);
  });

  it("does not bring back a device that was deleted after it used the request", async () => {
    await insertRequest("req-deleted");
    await consume("req-deleted", "udid-deleted");
    await env.DB.prepare(`DELETE FROM "devices" WHERE "identifier" = ?`).bind("udid-deleted").run();

    await expect(consume("req-deleted", "udid-deleted")).resolves.toBe(false);
    await expect(devicesWith("udid-deleted")).resolves.toHaveLength(0);
  });

  it("lists the requests of one team when asked to", async () => {
    await insertRequest("req-team");
    await insertRequest("req-no-team", null);
    const list = async (appleTeamId?: string) => {
      const requests = await runWithLayerAndEnv(
        DeviceRegistrationRequestRepo.use((repo) =>
          repo.findByOrg({ organizationId: ORG, activeOnly: true, appleTeamId, now: NOW }),
        ),
        DeviceRegistrationRequestRepoLive,
        env,
      );
      return requests.map((request) => request.id).toSorted();
    };

    await expect(list()).resolves.toStrictEqual(["req-no-team", "req-team"]);
    await expect(list(TEAM)).resolves.toStrictEqual(["req-team"]);
  });
});
