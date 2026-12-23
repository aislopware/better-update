import { env } from "cloudflare:workers";

import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get } = setupE2EWorker();

const NOW = "2026-01-01T00:00:00.000Z";
// D1 binds at most 100 parameters per statement.
const MANY = 120;

/** `n.i` counts from 0 to `MANY - 1`. */
const COUNTER = `WITH RECURSIVE n(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ${MANY})`;

const csv = (item: (index: number) => string) =>
  Array.from({ length: MANY }, (_, index) => item(index)).join(",");

describe("list filters", () => {
  let org: Awaited<ReturnType<typeof createOrg>>;
  let projectId: string;

  beforeAll(async () => {
    org = await createOrg("list-filters");
    projectId = await org.createProject("filters");
    const { organizationId } = org;
    await env.DB.batch(
      [
        `INSERT INTO "branches" ("id", "project_id", "name", "created_at") SELECT 'branch-' || i, '${projectId}', 'branch-' || i, '${NOW}' FROM n`,
        `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "group_id", "created_at") SELECT 'update-' || i, 'branch-' || i, '1.0.0', 'ios', 'seeded', 'group-' || i, '${NOW}' FROM n`,
        `INSERT INTO "builds" ("id", "project_id", "platform", "distribution", "created_at") SELECT 'build-' || i, '${projectId}', 'ios', 'ad-hoc', '${NOW}' FROM n`,
        `INSERT INTO "apple_teams" ("id", "organization_id", "apple_team_id", "apple_team_type") SELECT 'team-' || i, '${organizationId}', 'TEAM' || i, 'COMPANY_ORGANIZATION' FROM n`,
        `INSERT INTO "project_credential_binding" ("id", "organization_id", "project_id", "resource_type", "resource_id") SELECT 'binding-' || i, '${organizationId}', '${projectId}', 'appleTeam', 'team-' || i FROM n`,
        `INSERT INTO "devices" ("id", "organization_id", "identifier", "name", "device_class", "apple_team_id") SELECT 'device-' || i, '${organizationId}', 'udid-' || i, 'Phone', 'IPHONE', 'team-' || i FROM n`,
      ].map((insert) => env.DB.prepare(`${COUNTER} ${insert}`)),
    );
  });

  const totalOf = async (path: string, who = org.owner) => {
    const response = await get(path, who);
    expect(response.status).toBe(200);
    const { total } = await response.json<{ total: number }>();
    return total;
  };

  it("lists the devices of a member whose projects use many Apple teams", async () => {
    const developer = await org.join("developer", { role: "developer", projectId });
    await expect(totalOf("/api/devices", developer)).resolves.toBe(MANY);
  });

  it("takes any number of ids", async () => {
    await expect(
      totalOf(`/api/updates?projectId=${projectId}&branchId=${csv((index) => `branch-${index}`)}`),
    ).resolves.toBe(MANY);
    await expect(
      totalOf(`/api/devices?appleTeamId=${csv((index) => `team-${index}`)}`),
    ).resolves.toBe(MANY);
    await expect(totalOf("/api/devices?appleTeamId=team-1,team-2")).resolves.toBe(2);
  });

  it("takes any number of environments", async () => {
    const response = await get(
      `/api/env-vars?projectId=${projectId}&environments=${csv((index) => `env-${index}`)}`,
      org.owner,
    );
    expect(response.status).toBe(200);
  });

  it("takes a value that is repeated", async () => {
    await expect(totalOf(`/api/devices?deviceClass=${csv(() => "IPHONE")}`)).resolves.toBe(MANY);
    await expect(
      totalOf(`/api/builds?projectId=${projectId}&platform=${csv(() => "ios")}`),
    ).resolves.toBe(MANY);
    const audit = await get(`/api/audit-logs?resourceType=${csv(() => "project")}`, org.owner);
    expect(audit.status).toBe(200);
  });

  it.each(["/api/projects", "/api/devices"])(
    "finds nothing for a NUL in a search of %s",
    async (path) => {
      // Without the NUL and what follows, both lists hold a match.
      await expect(
        totalOf(`${path}?query=${path === "/api/devices" ? "Pho" : "fil"}`),
      ).resolves.not.toBe(0);
      await expect(
        totalOf(`${path}?query=${path === "/api/devices" ? "Pho" : "fil"}%00zz`),
      ).resolves.toBe(0);
    },
  );
});

describe("audit log time range", () => {
  let owner: { cookie: string };

  beforeAll(async () => {
    const org = await createOrg("audit-range");
    ({ owner } = org);
    await env.DB.batch(
      ["2026-03-01T11:59:59.999Z", "2026-03-01T12:00:00.000Z", "2026-03-01T12:00:00.001Z"].map(
        (createdAt) =>
          env.DB.prepare(
            `INSERT INTO "audit_logs" ("id", "organization_id", "actor_email", "action", "resource_type", "source", "created_at") VALUES (?1, ?2, 'a@example.com', 'webhook.update', 'webhook', 'session', ?1)`,
          ).bind(createdAt, org.organizationId),
      ),
    );
  });

  const range = async (name: "from" | "to", value: string) => {
    const response = await get(
      `/api/audit-logs?resourceType=webhook&${name}=${encodeURIComponent(value)}`,
      owner,
    );
    expect(response.status).toBe(200);
    const { items } = await response.json();
    return items.map((item: { id: string }) => item.id.slice(11)).toReversed();
  };

  it.each([
    "2026-03-01T12:00:00.000Z",
    "2026-03-01T12:00:00Z",
    "2026-03-01T12:00Z",
    "2026-03-01T19:00:00+07:00",
    "2026-03-01T07:00:00.000-05:00",
  ])("reads %s as the same instant", async (instant) => {
    await expect(range("from", instant)).resolves.toStrictEqual(["12:00:00.000Z", "12:00:00.001Z"]);
    await expect(range("to", instant)).resolves.toStrictEqual(["11:59:59.999Z", "12:00:00.000Z"]);
  });

  it("reads a date as its start in UTC", async () => {
    await expect(range("from", "2026-03-01")).resolves.toHaveLength(3);
    await expect(range("to", "2026-03-01")).resolves.toHaveLength(0);
  });

  it("applies the upper bound to later pages too", async () => {
    const to = encodeURIComponent("2026-03-01T19:00:00+07:00");
    const path = `/api/audit-logs?resourceType=webhook&limit=1&to=${to}`;
    const firstPage = await get(path, owner);
    const first = await firstPage.json();
    const secondPage = await get(`${path}&cursor=${first.nextCursor}`, owner);
    const second = await secondPage.json();
    expect([...first.items, ...second.items].map((item) => item.id)).toStrictEqual([
      "2026-03-01T12:00:00.000Z",
      "2026-03-01T11:59:59.999Z",
    ]);
  });

  it.each(["x", "", "2026-13-01", "2026-02-30", "1767225600", "2026-03-01T12:00:00 07:00"])(
    "refuses %j",
    async (value) => {
      const response = await get(`/api/audit-logs?from=${encodeURIComponent(value)}`, owner);
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        message: expect.stringMatching(/^Invalid request query: from: .*ISO 8601/u),
      });
    },
  );
});
