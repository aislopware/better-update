import { env } from "cloudflare:workers";
import { Effect, Result } from "effect";

import { DeviceRepo, DeviceRepoLive } from "../../../src/repositories/devices";
import { runResultWithLayerAndEnv, runWithLayerAndEnv } from "../../helpers/runtime";

import type { DeviceModel } from "../../../src/models";
import type { DeviceRepository } from "../../../src/repositories/devices";

// ── Helpers ───────────────────────────────────────────────────────

const call = async <Ret, Err>(use: (repo: DeviceRepository) => Effect.Effect<Ret, Err>) =>
  runWithLayerAndEnv(
    Effect.gen(function* () {
      const repo = yield* DeviceRepo;
      return yield* use(repo);
    }),
    DeviceRepoLive,
    env,
  );

const callResult = async <Ret, Err>(use: (repo: DeviceRepository) => Effect.Effect<Ret, Err>) =>
  runResultWithLayerAndEnv(
    Effect.gen(function* () {
      const repo = yield* DeviceRepo;
      return yield* use(repo);
    }),
    DeviceRepoLive,
    env,
  );

const insertOrg = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, `Org ${id}`, id, "2026-01-01T00:00:00Z")
    .run();

const insertTeam = async (id: string, organizationId: string) =>
  env.DB.prepare(
    `INSERT INTO "apple_teams" ("id", "organization_id", "apple_team_id", "apple_team_type", "created_at", "updated_at") VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      organizationId,
      id,
      "COMPANY_ORGANIZATION",
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00Z",
    )
    .run();

const insertDevice = async (device: {
  id: string;
  organizationId: string;
  identifier: string;
  name: string;
  deviceClass: string;
  createdAt: string;
  portalId?: string;
}) =>
  env.DB.prepare(
    `INSERT INTO "devices" ("id", "organization_id", "apple_team_id", "identifier", "name", "model", "device_class", "enabled", "apple_device_portal_id", "created_at", "updated_at") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      device.id,
      device.organizationId,
      null,
      device.identifier,
      device.name,
      null,
      device.deviceClass,
      1,
      device.portalId ?? null,
      device.createdAt,
      device.createdAt,
    )
    .run();

// ── Setup ─────────────────────────────────────────────────────────

beforeAll(async () => {
  await insertOrg("io-org");
  await insertOrg("io-org-2");
  await insertDevice({
    id: "dev-iphone",
    organizationId: "io-org",
    identifier: "ID-IPHONE-0001",
    name: "Alice iPhone",
    deviceClass: "IPHONE",
    createdAt: "2026-02-03T00:00:00Z",
  });
  await insertDevice({
    id: "dev-ipad",
    organizationId: "io-org",
    identifier: "ID-IPAD-0002",
    name: "Bob iPad",
    deviceClass: "IPAD",
    createdAt: "2026-02-02T00:00:00Z",
  });
  await insertDevice({
    id: "dev-mac",
    organizationId: "io-org",
    identifier: "ID-MAC-0003",
    name: "Carol Mac",
    deviceClass: "MAC",
    createdAt: "2026-02-01T00:00:00Z",
    portalId: "PORTAL-MAC-01",
  });
  await insertDevice({
    id: "dev-other",
    organizationId: "io-org-2",
    identifier: "ID-OTHER-0009",
    name: "Other Phone",
    deviceClass: "IPHONE",
    createdAt: "2026-02-04T00:00:00Z",
  });
});

// ── Tests ─────────────────────────────────────────────────────────

describe("DeviceRepo — D1 integration (Kysely + session)", () => {
  it("lists org-scoped devices with total, sort, and pagination", async () => {
    const page = await call((repo) =>
      repo.findByOrg({
        organizationId: "io-org",
        sort: "createdAt",
        order: "desc",
        limit: 2,
        offset: 0,
      }),
    );

    // Org scoping excludes io-org-2's device, so the total is 3, not 4.
    expect(page.total).toBe(3);
    expect(page.items.map((device) => device.id)).toStrictEqual(["dev-iphone", "dev-ipad"]);
    expect(page.items[0]).toMatchObject({
      name: "Alice iPhone",
      deviceClass: "IPHONE",
      enabled: true,
    });
  });

  it("matches via FTS for 3+ char queries and by substring for short queries", async () => {
    const fts = await call((repo) =>
      repo.findByOrg({
        organizationId: "io-org",
        sort: "createdAt",
        order: "desc",
        limit: 10,
        offset: 0,
        query: "iphone",
      }),
    );
    expect(fts.total).toBe(1);
    expect(fts.items.map((device) => device.id)).toStrictEqual(["dev-iphone"]);

    const short = await call((repo) =>
      repo.findByOrg({
        organizationId: "io-org",
        sort: "createdAt",
        order: "desc",
        limit: 10,
        offset: 0,
        query: "ca",
      }),
    );
    expect(short.total).toBe(1);
    expect(short.items.map((device) => device.id)).toStrictEqual(["dev-mac"]);
  });

  it("filters by Apple-portal sync state (portal id presence)", async () => {
    const unsynced = await call((repo) =>
      repo.findByOrg({
        organizationId: "io-org",
        sort: "createdAt",
        order: "desc",
        limit: 10,
        offset: 0,
        synced: false,
      }),
    );
    expect(unsynced.total).toBe(2);
    expect(unsynced.items.map((device) => device.id)).toStrictEqual(["dev-iphone", "dev-ipad"]);

    const synced = await call((repo) =>
      repo.findByOrg({
        organizationId: "io-org",
        sort: "createdAt",
        order: "desc",
        limit: 10,
        offset: 0,
        synced: true,
      }),
    );
    expect(synced.total).toBe(1);
    expect(synced.items.map((device) => device.id)).toStrictEqual(["dev-mac"]);
  });

  it("inserts a device and rejects a duplicate identifier with Conflict", async () => {
    await call((repo) =>
      repo.insert({
        id: "dev-new",
        organizationId: "io-org",
        appleTeamId: null,
        identifier: "ID-NEW-1000",
        name: "Dave Phone",
        model: null,
        deviceClass: "IPHONE",
        enabled: true,
        appleDevicePortalId: null,
        createdAt: "2026-02-05T00:00:00Z",
        updatedAt: "2026-02-05T00:00:00Z",
      }),
    );

    const inserted = await call((repo) => repo.findById({ id: "dev-new" }));
    expect(inserted).toMatchObject({ identifier: "ID-NEW-1000", name: "Dave Phone" });

    const conflict = await callResult((repo) =>
      repo.insert({
        id: "dev-dupe",
        organizationId: "io-org",
        appleTeamId: null,
        identifier: "ID-IPHONE-0001",
        name: "Clashing Device",
        model: null,
        deviceClass: "IPHONE",
        enabled: true,
        appleDevicePortalId: null,
        createdAt: "2026-02-06T00:00:00Z",
        updatedAt: "2026-02-06T00:00:00Z",
      }),
    );
    expect(Result.isFailure(conflict)).toBe(true);
    if (Result.isFailure(conflict)) {
      expect(conflict.failure).toMatchObject({ _tag: "Conflict" });
    }
  });

  it("filters by enabled state before paging, so the total agrees", async () => {
    await insertOrg("io-org-enabled");
    await insertTeam("team-enabled", "io-org-enabled");
    await Promise.all(
      Array.from({ length: 5 }, async (_, index) =>
        insertDevice({
          id: `dev-enabled-${String(index)}`,
          organizationId: "io-org-enabled",
          identifier: `ID-ENABLED-${String(index)}`,
          name: "Phone",
          deviceClass: "IPHONE",
          createdAt: `2026-03-0${String(index + 1)}T00:00:00Z`,
        }),
      ),
    );
    // The oldest device, so an unfiltered first page would not hold it.
    await call((repo) =>
      repo.update({ id: "dev-enabled-0", enabled: false, updatedAt: "2026-03-09T00:00:00Z" }),
    );

    const list = async (enabled: boolean) =>
      call((repo) =>
        repo.findByOrg({
          organizationId: "io-org-enabled",
          sort: "createdAt",
          order: "desc",
          limit: 1,
          offset: 0,
          enabled,
        }),
      );
    await expect(list(false)).resolves.toMatchObject({
      total: 1,
      items: [{ id: "dev-enabled-0" }],
    });
    await expect(list(true)).resolves.toMatchObject({ total: 4, items: [{ id: "dev-enabled-4" }] });
  });

  it("drops the portal id when a device changes team, and only then", async () => {
    await insertOrg("io-org-move");
    await insertTeam("team-a", "io-org-move");
    await insertTeam("team-b", "io-org-move");
    await insertDevice({
      id: "dev-move",
      organizationId: "io-org-move",
      identifier: "ID-MOVE",
      name: "Phone",
      deviceClass: "IPHONE",
      createdAt: "2026-03-01T00:00:00Z",
      portalId: "PORTAL-NONE",
    });
    const moveTo = async (appleTeamId: string | null | undefined, portalId: string) => {
      await call((repo) =>
        repo.applySync({
          inserts: [],
          links: [{ id: "dev-move", appleTeamId: "team-a", appleDevicePortalId: portalId }],
          updatedAt: "2026-03-02T00:00:00Z",
        }),
      );
      await call((repo) =>
        repo.update({ id: "dev-move", appleTeamId, updatedAt: "2026-03-03T00:00:00Z" }),
      );
      const device = await call((repo) => repo.findById({ id: "dev-move" }));
      return [device.appleTeamId, device.appleDevicePortalId];
    };

    await expect(moveTo(undefined, "P1")).resolves.toStrictEqual(["team-a", "P1"]);
    await expect(moveTo("team-a", "P2")).resolves.toStrictEqual(["team-a", "P2"]);
    await expect(moveTo("team-b", "P3")).resolves.toStrictEqual(["team-b", null]);
    await expect(moveTo(null, "P4")).resolves.toStrictEqual([null, null]);
  });

  it("writes a sync larger than one batch and counts the rows it added", async () => {
    await insertOrg("io-org-sync");
    await insertTeam("team-sync", "io-org-sync");
    await insertDevice({
      id: "dev-adopt",
      organizationId: "io-org-sync",
      identifier: "ID-ADOPT",
      name: "Phone",
      deviceClass: "IPHONE",
      createdAt: "2026-03-01T00:00:00Z",
    });
    const incoming = (index: number): DeviceModel => ({
      id: `dev-sync-${String(index)}`,
      organizationId: "io-org-sync",
      appleTeamId: "team-sync",
      identifier: `ID-SYNC-${String(index)}`,
      name: `Phone ${String(index)}`,
      model: null,
      deviceClass: "IPHONE",
      enabled: true,
      appleDevicePortalId: `PORTAL-${String(index)}`,
      createdAt: "2026-03-02T00:00:00Z",
      updatedAt: "2026-03-02T00:00:00Z",
    });
    // Registered by someone else after the plan was made.
    await call((repo) => repo.insert({ ...incoming(0), id: "dev-raced", name: "Raced" }));

    const result = await call((repo) =>
      repo.applySync({
        inserts: Array.from({ length: 100 }, (_, index) => incoming(index)),
        links: [{ id: "dev-adopt", appleTeamId: "team-sync", appleDevicePortalId: "PORTAL-A" }],
        updatedAt: "2026-03-02T00:00:00Z",
      }),
    );
    expect(result).toStrictEqual({ created: 99 });

    const devices = await call((repo) =>
      repo.findAllByOrg({ organizationId: "io-org-sync", appleTeamId: "team-sync" }),
    );
    expect(devices).toHaveLength(101);
    expect(devices.find((device) => device.id === "dev-raced")).toMatchObject({ name: "Raced" });
    expect(devices.find((device) => device.id === "dev-adopt")).toMatchObject({
      appleDevicePortalId: "PORTAL-A",
    });
  });

  it("reports adopting a device its team already has as a Conflict", async () => {
    await insertOrg("io-org-clash");
    await insertTeam("team-clash", "io-org-clash");
    const row = {
      organizationId: "io-org-clash",
      identifier: "ID-CLASH",
      name: "Phone",
      deviceClass: "IPHONE",
      createdAt: "2026-03-01T00:00:00Z",
    };
    await insertDevice({ ...row, id: "dev-clash-team" });
    await call((repo) =>
      repo.update({ id: "dev-clash-team", appleTeamId: "team-clash", updatedAt: row.createdAt }),
    );
    await insertDevice({ ...row, id: "dev-clash-none" });

    const result = await callResult((repo) =>
      repo.applySync({
        inserts: [],
        links: [{ id: "dev-clash-none", appleTeamId: "team-clash", appleDevicePortalId: "P" }],
        updatedAt: row.createdAt,
      }),
    );
    expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "Conflict" });
  });

  it("fails with NotFound for an unknown id", async () => {
    const result = await callResult((repo) => repo.findById({ id: "dev-missing" }));

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({ _tag: "NotFound" });
    }
  });
});
