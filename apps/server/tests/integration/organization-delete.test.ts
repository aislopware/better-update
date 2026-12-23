import { env } from "cloudflare:workers";

import { CREDENTIAL_OBJECT_TABLES } from "../../src/auth/organization-deletion";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, parseCookies, post } = setupE2EWorker();

const NOW = "2026-01-01T00:00:00Z";

/** The one string value of a query, or null. */
const value = async (sql: string, ...args: readonly unknown[]) =>
  env.DB.prepare(sql)
    .bind(...args)
    .first<string | number>("value");

/** A signed-in owner of an organization with one project, plus what hangs off it. */
const seedOrganization = async (slug: string) => {
  const signedUp = await post("/api/auth/sign-up/email", {
    name: slug,
    email: `${slug}@example.com`,
    password: "SecureP@ss123",
  });
  expect(signedUp.status).toBe(200);
  const created = await post(
    "/api/auth/organization/create",
    { name: slug, slug },
    { cookie: parseCookies(signedUp) },
  );
  expect(created.status).toBe(200);
  const { id: organizationId } = await created.json();
  const activated = await post(
    "/api/auth/organization/set-active",
    { organizationId },
    { cookie: parseCookies(signedUp) },
  );
  expect(activated.status).toBe(200);
  const cookie = parseCookies(activated);

  // Creates the three built-in branches and channels too.
  const project = await post("/api/projects", { name: slug, slug }, { cookie });
  expect(project.status).toBe(201);
  const { id: projectId } = await project.json();
  const branchId = await value(
    `SELECT "id" AS "value" FROM "branches" WHERE "project_id" = ? AND "name" = 'production'`,
    projectId,
  );

  const credentialKey = `apple-push-keys/${organizationId}/key.p8.enc`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at") VALUES (?, 'application/javascript', 'js', 8, ?, ?)`,
    ).bind(`hash-${slug}`, `assets/hash-${slug}`, NOW),
    env.DB.prepare(
      `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "group_id", "created_at") VALUES (?, ?, '1.0.0', 'ios', 'seed', ?, ?)`,
    ).bind(`update-${slug}`, branchId, `group-${slug}`, NOW),
    env.DB.prepare(
      `INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch") VALUES (?, 'bundle', ?, 1)`,
    ).bind(`update-${slug}`, `hash-${slug}`),
    env.DB.prepare(
      `INSERT INTO "apple_teams" ("id", "organization_id", "apple_team_id", "apple_team_type") VALUES (?, ?, 'AAAAAAAAAA', 'COMPANY_ORGANIZATION')`,
    ).bind(`team-${slug}`, organizationId),
    env.DB.prepare(
      `INSERT INTO "apple_push_keys" ("id", "organization_id", "apple_team_id", "key_id", "r2_key", "wrapped_dek", "vault_version") VALUES (?, ?, ?, 'KEY0000000', ?, 'x', 1)`,
    ).bind(`push-${slug}`, organizationId, `team-${slug}`, credentialKey),
    env.DB.prepare(
      `INSERT INTO "ios_bundle_configurations" ("id", "organization_id", "project_id", "bundle_identifier", "distribution_type", "apple_team_id") VALUES (?, ?, ?, 'com.example.app', 'APP_STORE', ?)`,
    ).bind(`config-${slug}`, organizationId, projectId, `team-${slug}`),
  ]);

  const objects = {
    builds: [
      `builds/${organizationId}/${projectId}/app.ipa`,
      `sourcemaps/${organizationId}/${projectId}/update.map`,
    ],
    assets: [`patches/${projectId}/1.0.0/ios/a__b.bsdiff`, `logos/${projectId}`],
  };
  await Promise.all([
    ...objects.builds.map(async (key) => env.BUILD_BUCKET.put(key, "x")),
    ...objects.assets.map(async (key) => env.ASSETS_BUCKET.put(key, "x")),
    env.CREDENTIAL_ARTIFACTS.put(credentialKey, "x"),
  ]);

  const storedObjects = async () => {
    const heads = await Promise.all([
      ...objects.builds.map(async (key) => env.BUILD_BUCKET.head(key)),
      ...objects.assets.map(async (key) => env.ASSETS_BUCKET.head(key)),
      env.CREDENTIAL_ARTIFACTS.head(credentialKey),
    ]);
    return heads.filter((head) => head !== null).length;
  };

  const countRows = async (table: string) =>
    value(`SELECT COUNT(*) AS "value" FROM "${table}" WHERE "organization_id" = ?`, organizationId);

  return { cookie, credentialKey, organizationId, projectId, slug, countRows, storedObjects };
};

const deleteOrganization = async (organizationId: string, cookie: string) =>
  post("/api/auth/organization/delete", { organizationId }, { cookie });

/**
 * Let the first batch that contains `fragment` commit, then fail it. With
 * `andReads`, the look at the organization row that follows fails too.
 */
const loseAnswerOf = (fragment: string, options?: { readonly andReads: boolean }) => {
  const prepare = env.DB.prepare.bind(env.DB);
  const batch = env.DB.batch.bind(env.DB);
  const isTarget = new WeakSet<D1PreparedStatement>();
  let isLost = false;
  const prepareSpy = vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
    const statement = prepare(query);
    const bind = statement.bind.bind(statement);
    vi.spyOn(statement, "bind").mockImplementation((...values) => {
      const bound = bind(...values);
      if (query.includes(fragment)) {
        isTarget.add(bound);
      }
      if (isLost && options?.andReads === true && query.startsWith("SELECT 1 FROM")) {
        vi.spyOn(bound, "first").mockRejectedValue(new Error("D1_ERROR: Network connection lost."));
      }
      return bound;
    });
    return statement;
  });
  const batchSpy = vi.spyOn(env.DB, "batch").mockImplementation(async (statements) => {
    const results = await batch(statements);
    if (!isLost && statements.some((statement) => isTarget.has(statement))) {
      isLost = true;
      throw new Error("D1_ERROR: Network connection lost.");
    }
    return results;
  });
  return {
    mockRestore: () => {
      prepareSpy.mockRestore();
      batchSpy.mockRestore();
    },
  };
};

const tablesWithColumn = async (column: string) => {
  // D1 keeps `_cf_*` tables of its own and refuses to describe them.
  const { results: tables } = await env.DB.prepare(
    `SELECT "name" FROM sqlite_master WHERE "type" = 'table' AND "name" NOT GLOB '_cf_*' AND "name" NOT GLOB 'sqlite_*'`,
  ).all<{ name: string }>();
  const columns = await env.DB.batch<{ name: string }>(
    tables.map(({ name }) => env.DB.prepare(`PRAGMA table_info("${name}")`)),
  );
  return tables
    .filter((_table, index) => columns[index]?.results.some((row) => row.name === column))
    .map((table) => table.name);
};

describe("deleting an organization", () => {
  it("removes its rows and its stored objects, and leaves other organizations alone", async () => {
    const doomed = await seedOrganization("org-delete-doomed");
    const kept = await seedOrganization("org-delete-kept");
    const log = vi.spyOn(console, "warn");

    const response = await deleteOrganization(doomed.organizationId, doomed.cookie);
    expect(response.status).toBe(200);

    const tables = await tablesWithColumn("organization_id");
    expect(tables).toContain("member");
    const left = await Promise.all(
      tables.map(async (table) => ({ table, rows: await doomed.countRows(table) })),
    );
    expect(left.filter(({ rows }) => rows !== 0)).toStrictEqual([]);
    await expect(
      value(`SELECT "id" AS "value" FROM "organization" WHERE "id" = ?`, doomed.organizationId),
    ).resolves.toBeNull();
    await expect(
      value(`SELECT "id" AS "value" FROM "updates" WHERE "id" = ?`, `update-${doomed.slug}`),
    ).resolves.toBeNull();
    await expect(doomed.storedObjects()).resolves.toBe(0);

    // The audit log went with the organization, so this line is the record.
    const record = log.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .find((line) => line.message === "Deleting organization");
    expect(record).toMatchObject({
      organizationId: doomed.organizationId,
      actorUserId: expect.any(String),
      projectCount: 1,
      projectIds: [doomed.projectId],
      credentialKeys: [doomed.credentialKey],
    });

    await expect(kept.countRows("projects")).resolves.toBe(1);
    await expect(kept.storedObjects()).resolves.toBe(5);
    const stillThere = await get(`/api/projects/${kept.projectId}`, { cookie: kept.cookie });
    expect(stillThere.status).toBe(200);
  });

  it("deletes a device that is registered under two Apple teams", async () => {
    const organization = await seedOrganization("org-delete-two-teams");
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "apple_teams" ("id", "organization_id", "apple_team_id", "apple_team_type") VALUES ('second-team', ?, 'BBBBBBBBBB', 'COMPANY_ORGANIZATION')`,
      ).bind(organization.organizationId),
      ...[`team-${organization.slug}`, "second-team"].map((team) =>
        env.DB.prepare(
          `INSERT INTO "devices" ("id", "organization_id", "apple_team_id", "identifier", "name", "device_class") VALUES (?, ?, ?, '00008030-001C45663C90802E', 'Phone', 'IPHONE')`,
        ).bind(`device-${team}`, organization.organizationId, team),
      ),
    ]);

    const response = await deleteOrganization(organization.organizationId, organization.cookie);

    expect(response.status).toBe(200);
    await expect(organization.countRows("devices")).resolves.toBe(0);
    await expect(organization.countRows("apple_teams")).resolves.toBe(0);
  });

  it("deletes the stored objects even when the request fails after the rows are gone", async () => {
    const organization = await seedOrganization("org-delete-late-fault");
    // Uploaded after the delete had read which files there are.
    const lateUpload = `asc-api-keys/${organization.organizationId}/late.p8.enc`;
    await env.CREDENTIAL_ARTIFACTS.put(lateUpload, "x");
    // The plugin writes the session once more after the rows.
    const put = vi.spyOn(env.SESSION_KV, "put").mockRejectedValue(new Error("KV unavailable"));

    const response = await deleteOrganization(organization.organizationId, organization.cookie);
    put.mockRestore();

    expect(response.status).toBe(500);
    await expect(organization.countRows("member")).resolves.toBe(0);
    await expect(organization.storedObjects()).resolves.toBe(0);
    await expect(env.CREDENTIAL_ARTIFACTS.head(lateUpload)).resolves.toBeNull();
  });

  it("finishes a delete whose answer from the database was lost", async () => {
    const organization = await seedOrganization("org-delete-lost-answer");
    const lost = loseAnswerOf('DELETE FROM "organization"');

    const response = await deleteOrganization(organization.organizationId, organization.cookie);
    lost.mockRestore();

    expect(response.status).toBe(200);
    await expect(organization.countRows("member")).resolves.toBe(0);
    await expect(organization.storedObjects()).resolves.toBe(0);
  });

  it("does not claim that nothing changed when it cannot tell", async () => {
    const organization = await seedOrganization("org-delete-unknown");
    const logged = vi.spyOn(console, "error");
    const lost = loseAnswerOf('DELETE FROM "organization"', { andReads: true });

    const response = await deleteOrganization(organization.organizationId, organization.cookie);
    lost.mockRestore();

    expect(response.status).toBe(500);
    const { message } = await response.json();
    expect(message).toContain("may or may not be deleted");
    const records = logged.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(records).toContainEqual(
      expect.objectContaining({
        message: "Organization delete failed",
        outcome: "unknown",
        storage: expect.arrayContaining([
          organization.credentialKey,
          `builds/${organization.organizationId}/`,
        ]),
      }),
    );
  });

  it("changes nothing when the delete fails", async () => {
    const organization = await seedOrganization("org-delete-blocked");
    await env.DB.prepare(
      `CREATE TRIGGER "block_project_delete" BEFORE DELETE ON "projects" BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
    ).run();

    const response = await deleteOrganization(organization.organizationId, organization.cookie);
    await env.DB.prepare(`DROP TRIGGER "block_project_delete"`).run();

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      code: "ORGANIZATION_DELETE_FAILED",
      message: expect.stringContaining("nothing was changed"),
    });
    await expect(organization.countRows("member")).resolves.toBe(1);
    await expect(organization.countRows("projects")).resolves.toBe(1);
    await expect(organization.storedObjects()).resolves.toBe(5);
    await expect(
      value(
        `SELECT COUNT(*) AS "value" FROM "updates" WHERE "id" = ?`,
        "update-org-delete-blocked",
      ),
    ).resolves.toBe(1);
  });

  it("refuses a sign-in older than 24 hours", async () => {
    const organization = await seedOrganization("org-delete-stale");
    // Only the session cookie: the cached session data would hide the change.
    const sessionCookie = organization.cookie
      .split("; ")
      .find((cookie) => cookie.includes("session_token="));
    const token = decodeURIComponent(sessionCookie?.split("=")[1] ?? "").split(".")[0] ?? "";
    const stored = JSON.parse((await env.SESSION_KV.get(token)) ?? "null");
    await env.SESSION_KV.put(
      token,
      JSON.stringify({
        ...stored,
        session: {
          ...stored.session,
          createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        },
      }),
    );

    const response = await deleteOrganization(organization.organizationId, sessionCookie ?? "");

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "SESSION_NOT_FRESH" });
    await expect(organization.countRows("member")).resolves.toBe(1);
    await expect(organization.countRows("projects")).resolves.toBe(1);
    await expect(organization.storedObjects()).resolves.toBe(5);
  });

  it("refuses a session that has signed out, whatever its cookies still say", async () => {
    const organization = await seedOrganization("org-delete-signed-out");
    // The signed cache cookie, good for five minutes without a look at KV.
    expect(organization.cookie).toContain("session_data=");
    const signedOut = await post("/api/auth/sign-out", {}, { cookie: organization.cookie });
    expect(signedOut.status).toBe(200);

    const response = await deleteOrganization(organization.organizationId, organization.cookie);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "SESSION_NOT_FRESH" });
    await expect(organization.countRows("member")).resolves.toBe(1);
    await expect(organization.countRows("projects")).resolves.toBe(1);
    await expect(organization.storedObjects()).resolves.toBe(5);
  });

  // A table missing from the list leaves its sealed files in the bucket forever.
  it("knows every table that names an object of an organization", async () => {
    const [withKey, withOrganization] = await Promise.all([
      tablesWithColumn("r2_key"),
      tablesWithColumn("organization_id"),
    ]);
    expect(withKey.filter((table) => withOrganization.includes(table)).toSorted()).toStrictEqual([
      ...CREDENTIAL_OBJECT_TABLES,
    ]);
  });
});
