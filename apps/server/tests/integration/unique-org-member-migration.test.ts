import { env } from "cloudflare:workers";

const NOW = "2026-01-01T00:00:00.000Z";
const ORG = "uom-org";
const CLEAN_ORG = "uom-clean-org";

const insertOrg = (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?1, ?1, ?1, ?2)`,
  ).bind(id, NOW);

const insertUser = (id: string) =>
  env.DB.prepare(
    `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES (?1, ?1, ?1 || '@example.com', 1, ?2, ?2)`,
  ).bind(id, NOW);

const insertMember = (id: string, organizationId: string, userId: string, role: string) =>
  env.DB.prepare(
    `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, ?, ?)`,
  ).bind(id, organizationId, userId, role, NOW);

const insertProject = (id: string) =>
  env.DB.prepare(
    `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?1, ?2, ?1, ?1, ?3)`,
  ).bind(id, ORG, NOW);

const grantProject = (projectId: string, memberId: string, role: string) =>
  env.DB.prepare(
    `INSERT INTO "project_member" ("id", "organization_id", "project_id", "principal_type", "principal_id", "role", "created_at") VALUES (?1 || ?3, ?2, ?1, 'member', ?3, ?4, ?5)`,
  ).bind(projectId, ORG, memberId, role, NOW);

const grantAllProjects = (memberId: string, role: string) =>
  env.DB.prepare(
    `INSERT INTO "org_project_member" ("id", "organization_id", "principal_type", "principal_id", "role", "created_at") VALUES (?2, ?1, 'member', ?2, ?3, ?4)`,
  ).bind(ORG, memberId, role, NOW);

const runMigration = async () => {
  const migration = env.TEST_MIGRATIONS.find(({ name }) => name.startsWith("0113_"));
  return env.DB.batch((migration?.queries ?? []).map((statement) => env.DB.prepare(statement)));
};

/** Undo what the setup file already ran on an empty database. */
const restoreOldIndexes = async () =>
  env.DB.batch([
    env.DB.prepare(`DROP INDEX "member_organization_user_uidx"`),
    env.DB.prepare(`CREATE INDEX "member_organization_id_idx" ON "member" ("organization_id")`),
  ]);

const rows = async (sql: string) => {
  const { results } = await env.DB.prepare(sql).all();
  return results;
};

describe("migration 0113: one membership per person and organization", () => {
  beforeAll(async () => {
    await restoreOldIndexes();
    await env.DB.batch([
      insertOrg(ORG),
      insertOrg(CLEAN_ORG),
      insertUser("uom-late-admin"),
      insertUser("uom-owner"),
      insertUser("uom-single"),
      insertProject("uom-project-a"),
      insertProject("uom-project-b"),
      // In force today is the plain member row; the admin row came later.
      insertMember("m-kept", ORG, "uom-late-admin", "member"),
      insertMember("m-dormant-admin", ORG, "uom-late-admin", "admin"),
      grantProject("uom-project-a", "m-kept", "reporter"),
      grantProject("uom-project-a", "m-dormant-admin", "maintainer"),
      grantProject("uom-project-b", "m-dormant-admin", "developer"),
      grantAllProjects("m-dormant-admin", "developer"),
      // An owner row stays even when it is not the first.
      insertMember("m-before-owner", ORG, "uom-owner", "member"),
      insertMember("m-owner", ORG, "uom-owner", "owner"),
      insertMember("m-single", ORG, "uom-single", "admin"),
      // The same person in another organization is not a duplicate.
      insertMember("m-elsewhere", CLEAN_ORG, "uom-late-admin", "admin"),
    ]);
    await runMigration();
  });

  it("keeps the owner row, else the row in force, with its role as it was", async () => {
    await expect(rows(`SELECT "id", "role" FROM "member" ORDER BY "id"`)).resolves.toStrictEqual([
      { id: "m-elsewhere", role: "admin" },
      { id: "m-kept", role: "member" },
      { id: "m-owner", role: "owner" },
      { id: "m-single", role: "admin" },
    ]);
  });

  it("does not hand the dropped grants to the row that stays", async () => {
    await expect(
      rows(`SELECT "project_id", "principal_id", "role" FROM "project_member"`),
    ).resolves.toStrictEqual([
      { project_id: "uom-project-a", principal_id: "m-kept", role: "reporter" },
    ]);
    await expect(rows(`SELECT "id" FROM "org_project_member"`)).resolves.toStrictEqual([]);
  });

  it("audits every dropped row with the roles it carried", async () => {
    const audited = await rows(
      `SELECT "organization_id", "actor_id", "actor_email", "action", "resource_type", "resource_id", "source", "metadata" FROM "audit_logs" ORDER BY "resource_id"`,
    );
    const common = {
      organization_id: ORG,
      actor_id: null,
      actor_email: "migration:0113",
      action: "member.delete",
      resource_type: "member",
      source: "session",
    };
    expect(
      audited.map((row) => Object.assign(row, { metadata: JSON.parse(String(row["metadata"])) })),
    ).toStrictEqual([
      {
        ...common,
        resource_id: "m-before-owner",
        metadata: {
          reason: "duplicate-membership",
          userId: "uom-owner",
          keptMemberId: "m-owner",
          keptRole: "owner",
          droppedRole: "member",
          droppedAllProjectsRole: null,
          droppedProjectRoles: [],
        },
      },
      {
        ...common,
        resource_id: "m-dormant-admin",
        metadata: {
          reason: "duplicate-membership",
          userId: "uom-late-admin",
          keptMemberId: "m-kept",
          keptRole: "member",
          droppedRole: "admin",
          droppedAllProjectsRole: "developer",
          droppedProjectRoles: [
            { projectId: "uom-project-a", role: "maintainer" },
            { projectId: "uom-project-b", role: "developer" },
          ],
        },
      },
    ]);
  });

  it("refuses a second membership from now on", async () => {
    await expect(insertMember("m-again", ORG, "uom-single", "member").run()).rejects.toThrow(
      /UNIQUE constraint failed/u,
    );
  });

  it("reads the grants of the dropped rows only", async () => {
    await restoreOldIndexes();
    await env.DB.batch([
      insertMember("m-twice-1", ORG, "uom-single", "member"),
      insertMember("m-twice-2", ORG, "uom-single", "member"),
      env.DB.prepare(
        `WITH RECURSIVE n(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM n WHERE i + 1 < 1000) INSERT INTO "project_member" ("id", "organization_id", "project_id", "principal_type", "principal_id", "role") SELECT 'other-' || i, ?, 'uom-project-a', 'member', 'other-' || i, 'reporter' FROM n`,
      ).bind(ORG),
      env.DB.prepare(
        `WITH RECURSIVE n(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM n WHERE i + 1 < 1000) INSERT INTO "org_project_member" ("id", "organization_id", "principal_type", "principal_id", "role") SELECT 'other-' || i, ?, 'member', 'other-' || i, 'reporter' FROM n`,
      ).bind(ORG),
    ]);

    const [, audit] = await runMigration();
    expect(audit?.meta.changes).toBe(2);
    expect(audit?.meta.rows_read).toBeLessThan(100);
  });

  it("changes nothing in a database without duplicates", async () => {
    const snapshot = async () => ({
      members: await rows(`SELECT * FROM "member" ORDER BY "id"`),
      grants: await rows(`SELECT * FROM "project_member" ORDER BY "id"`),
      audits: await rows(`SELECT "id" FROM "audit_logs" ORDER BY "id"`),
    });
    const before = await snapshot();
    await restoreOldIndexes();
    await runMigration();
    await expect(snapshot()).resolves.toStrictEqual(before);
    await expect(
      rows(`SELECT "name" FROM "sqlite_master" WHERE "name" LIKE 'member_merge%'`),
    ).resolves.toStrictEqual([]);
  });
});
