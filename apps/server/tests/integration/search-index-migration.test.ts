import { env } from "cloudflare:workers";

// The search tables hold one row per device and per project, kept by triggers.
// They have no index on the id, so finding a row by it reads the whole table.

const TABLES = [
  { table: "devices", search: "devices_fts", idColumn: "device_id", second: "identifier" },
  { table: "projects", search: "projects_fts", idColumn: "project_id", second: "slug" },
] as const;

const counter = (count: number) =>
  `WITH RECURSIVE n(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ${count})`;

const insertOrg = (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?1, ?1, ?1, '2026-01-01T00:00:00.000Z')`,
  ).bind(id);

/** `count` devices and as many projects, named and numbered after the organization. */
const insertRows = (org: string, count: number) => [
  env.DB.prepare(
    `${counter(count)} INSERT INTO "devices" ("id", "organization_id", "identifier", "name", "device_class") SELECT '${org}-' || i, '${org}', '${org}-udid-' || i, '${org} phone ' || i, 'IPHONE' FROM n`,
  ),
  env.DB.prepare(
    `${counter(count)} INSERT INTO "projects" ("id", "organization_id", "slug", "name", "created_at") SELECT '${org}-' || i, '${org}', '${org}-slug-' || i, '${org} app ' || i, '2026-01-01T00:00:00.000Z' FROM n`,
  ),
];

/** The text only the search row of `id` holds. */
const uniqueText = (table: (typeof TABLES)[number], id: string) =>
  id.replace("-", table.table === "devices" ? "-udid-" : "-slug-");

const found = async (table: (typeof TABLES)[number], term: string) => {
  const { results } = await env.DB.prepare(
    `SELECT "${table.idColumn}" AS "id" FROM "${table.search}" WHERE "${table.search}" MATCH ? ORDER BY 1`,
  )
    .bind(`"${term}"`)
    .all<{ id: string }>();
  return results.map((row) => row.id);
};

const rowsRead = async (sql: string) => {
  const { meta } = await env.DB.prepare(sql).run();
  return meta.rows_read;
};

/** Go back to the state before the migration, which the setup file already ran. */
const undoMigration = async () => {
  const before = env.TEST_MIGRATIONS.flatMap(({ queries }) => queries).filter((query) =>
    /CREATE TRIGGER "(?:devices|projects)_(?:ai|au|ad)"/u.test(query),
  );
  await env.DB.batch(
    [
      ...["devices", "projects"].flatMap((table) => [
        `DROP TRIGGER "${table}_ai"`,
        `DROP TRIGGER "${table}_au"`,
        `DROP TRIGGER "${table}_ad"`,
        `DROP TABLE "${table}_search_rows"`,
      ]),
      ...before.slice(0, 6),
    ].map((sql) => env.DB.prepare(sql)),
  );
};

const runMigration = async () => {
  const migration = env.TEST_MIGRATIONS.find(({ name }) => name.startsWith("0114_"));
  await env.DB.batch((migration?.queries ?? []).map((statement) => env.DB.prepare(statement)));
};

describe("migration 0114: search rows are found by rowid", () => {
  beforeAll(async () => {
    await undoMigration();
    // Rows from before the migration, then rows from after it.
    await env.DB.batch([
      insertOrg("older"),
      insertOrg("leaving"),
      insertOrg("staying"),
      ...insertRows("older", 3),
      ...insertRows("leaving", 100),
    ]);
    await runMigration();
    await env.DB.batch(insertRows("staying", 2000));
  });

  describe.each(TABLES)("$table", (table) => {
    it("finds rows from before and after the migration", async () => {
      await expect(found(table, "older ")).resolves.toStrictEqual([
        "older-0",
        "older-1",
        "older-2",
      ]);
      await expect(found(table, "staying")).resolves.toHaveLength(2000);
    });

    it.each(["older-1", "staying-1"])("follows a change of %s", async (id) => {
      const read = await rowsRead(
        `UPDATE "${table.table}" SET "name" = 'renamed', "${table.second}" = 'moved-${id}' WHERE "id" = '${id}'`,
      );
      expect(read).toBeLessThan(100);
      await expect(found(table, `moved-${id}`)).resolves.toStrictEqual([id]);
      await expect(found(table, "renamed")).resolves.toContain(id);
      await expect(found(table, uniqueText(table, id))).resolves.not.toContain(id);
    });

    it.each(["older-2", "staying-2"])("forgets %s once it is deleted", async (id) => {
      await expect(found(table, uniqueText(table, id))).resolves.toContain(id);
      await env.DB.prepare(`DELETE FROM "${table.table}" WHERE "id" = ?`).bind(id).run();
      await expect(found(table, uniqueText(table, id))).resolves.not.toContain(id);
    });

    it("deletes many rows without reading the others for each one", async () => {
      const read = await rowsRead(
        `DELETE FROM "${table.table}" WHERE "organization_id" = 'leaving'`,
      );
      // 100 rows of 2,100: a scan for each would read over 200,000.
      expect(read).toBeLessThan(20_000);
      await expect(found(table, "leaving")).resolves.toStrictEqual([]);
      await expect(
        env.DB.prepare(
          `SELECT count(*) AS "left" FROM "${table.table}_search_rows" WHERE "${table.idColumn}" LIKE 'leaving%'`,
        ).first(),
      ).resolves.toStrictEqual({ left: 0 });
    });
  });
});
