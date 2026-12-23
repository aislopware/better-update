import { env } from "cloudflare:workers";

import guide from "../../../../docs/self-hosting.md?raw";

// Operators run these statements on their production database, so they are taken
// from the guide itself.

/** The SQL block that holds `marker`, with its `<placeholders>` filled in. */
const statement = (marker: string, values: Readonly<Record<string, string>> = {}) => {
  const block = [...guide.matchAll(/```sql\n(?<sql>.*?)```/gsu)]
    .map((match) => match.groups?.["sql"] ?? "")
    .find((sql) => sql.includes(marker));
  return Object.entries(values).reduce(
    (sql, [name, value]) => sql.replaceAll(`<${name}>`, value),
    block ?? `The guide has no statement with ${marker}`,
  );
};

const insert = (table: string, row: Readonly<Record<string, string | number | null>>) =>
  env.DB.prepare(
    `INSERT INTO "${table}" (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
      .map(() => "?")
      .join(", ")})`,
  ).bind(...Object.values(row));

const insertOrg = (id: string) =>
  insert("organization", { id, name: id, slug: id, created_at: "2026-01-01T00:00:00.000Z" });

const day = (date: string) => `2026-${date}T00:00:00.000Z`;

describe("the check and repair of renamed environments", () => {
  /** A variable whose id says which name its value was sealed under. */
  const variable = (
    org: string,
    id: string,
    environment: string,
    sealedOn: string,
    key = `KEY_${id.toUpperCase().replaceAll("-", "_")}`,
  ) => [
    insert("env_vars", {
      id,
      organization_id: org,
      scope: "global",
      environment,
      key,
      visibility: "sensitive",
      current_revision_id: `revision-${id}`,
    }),
    insert("env_var_revisions", {
      id: `revision-${id}`,
      env_var_id: id,
      organization_id: org,
      revision_number: 1,
      value_ciphertext: "x",
      wrapped_dek: "x",
      vault_version: 1,
      created_at: day(sealedOn),
    }),
  ];

  const rename = (org: string, from: string, to: string, on: string) =>
    insert("audit_logs", {
      id: `${org}-${from}-${to}`,
      organization_id: org,
      actor_email: "admin@example.com",
      action: "environment.rename",
      resource_type: "environment",
      metadata: JSON.stringify({ from, to }),
      source: "session",
      created_at: day(on),
    });

  const check = async () => {
    const { results } = await env.DB.prepare(statement("environment.rename")).all<{
      organization_id: string;
      environment: string;
      sealed_name: string;
      unreadable: number;
      variable_ids: string;
    }>();
    return results;
  };

  const repair = (sealed_name: string, variable_ids: string) =>
    env.DB.prepare(statement("UPDATE env_vars", { sealed_name, variable_ids }));

  const environments = async () => {
    const { results } = await env.DB.prepare(
      `SELECT "id", "environment" FROM "env_vars" ORDER BY "id"`,
    ).all();
    return results;
  };

  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM "organization"`).run();
  });

  it("finds the name each value was sealed under, then moves only the unreadable ones", async () => {
    await env.DB.batch([
      insertOrg("chain"),
      insertOrg("back"),
      // qa became staging, then prod.
      rename("chain", "qa", "staging", "03-01"),
      rename("chain", "staging", "prod", "04-01"),
      ...variable("chain", "qa-1", "prod", "02-01"),
      ...variable("chain", "qa-2", "prod", "02-02"),
      ...variable("chain", "staging-1", "prod", "03-15"),
      ...variable("chain", "prod-1", "prod", "05-01"),
      // beta became gamma, the values broke, and it was renamed back.
      rename("back", "beta", "gamma", "03-01"),
      rename("back", "gamma", "beta", "04-01"),
      ...variable("back", "beta-1", "beta", "02-01"),
      ...variable("back", "gamma-1", "beta", "03-15"),
      ...variable("back", "beta-2", "beta", "05-01"),
    ]);

    const found = await check();
    expect(found).toStrictEqual([
      {
        organization_id: "back",
        environment: "beta",
        sealed_name: "gamma",
        unreadable: 1,
        variable_ids: "'gamma-1'",
      },
      {
        organization_id: "chain",
        environment: "prod",
        sealed_name: "qa",
        unreadable: 2,
        variable_ids: expect.stringMatching(/^'qa-[12]', 'qa-[12]'$/u),
      },
      {
        organization_id: "chain",
        environment: "prod",
        sealed_name: "staging",
        unreadable: 1,
        variable_ids: "'staging-1'",
      },
    ]);

    await env.DB.batch(
      found.map(({ sealed_name, variable_ids }) => repair(sealed_name, variable_ids)),
    );

    await expect(environments()).resolves.toStrictEqual([
      { id: "beta-1", environment: "beta" },
      { id: "beta-2", environment: "beta" },
      { id: "gamma-1", environment: "gamma" },
      { id: "prod-1", environment: "prod" },
      { id: "qa-1", environment: "qa" },
      { id: "qa-2", environment: "qa" },
      { id: "staging-1", environment: "staging" },
    ]);
  });

  it("repairs a name that two environments had, from one check", async () => {
    await env.DB.batch([
      insertOrg("reused"),
      // qa became qa-old, then next became qa.
      rename("reused", "qa", "qa-old", "03-01"),
      rename("reused", "next", "qa", "04-01"),
      ...variable("reused", "qa-1", "qa-old", "02-01", "API_URL"),
      ...variable("reused", "next-1", "qa", "02-01", "API_URL"),
    ]);
    const saved = await check();
    expect(saved).toMatchObject([
      { environment: "qa", sealed_name: "next", variable_ids: "'next-1'" },
      { environment: "qa-old", sealed_name: "qa", variable_ids: "'qa-1'" },
    ]);

    // The other row still holds the key there, so this one waits for it.
    await expect(repair("qa", "'qa-1'").run()).rejects.toThrow("UNIQUE constraint failed");
    await repair("next", "'next-1'").run();
    await repair("qa", "'qa-1'").run();

    await expect(environments()).resolves.toStrictEqual([
      { id: "next-1", environment: "next" },
      { id: "qa-1", environment: "qa" },
    ]);
    // Why the guide says not to repair from a second check: this row is wrong.
    await expect(check()).resolves.toMatchObject([
      { environment: "qa", sealed_name: "next", variable_ids: "'qa-1'" },
    ]);
    expect(guide).toContain("never from a second check");
  });
});

describe("the list of duplicate memberships", () => {
  const member = (id: string, role: string) =>
    insert("member", {
      id,
      organization_id: "twice",
      user_id: "twice-user",
      role,
      created_at: day("01-01"),
    });

  it("shows what each row grants, reading the grants of those rows only", async () => {
    const COUNTER =
      "WITH RECURSIVE n(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM n WHERE i + 1 < 1000)";
    await env.DB.batch([
      // Migration 0113 put the unique index in place.
      env.DB.prepare(`DROP INDEX "member_organization_user_uidx"`),
      insertOrg("twice"),
      insert("user", {
        id: "twice-user",
        name: "Twice",
        email: "twice@example.com",
        email_verified: 1,
        created_at: day("01-01"),
        updated_at: day("01-01"),
      }),
      insert("projects", {
        id: "twice-project",
        organization_id: "twice",
        name: "twice",
        slug: "twice",
        created_at: day("01-01"),
      }),
      member("first", "member"),
      member("second", "owner"),
      env.DB.prepare(
        `INSERT INTO "project_member" ("id", "organization_id", "project_id", "principal_type", "principal_id", "role") VALUES ('grant', 'twice', 'twice-project', 'member', 'first', 'maintainer')`,
      ),
      env.DB.prepare(
        `${COUNTER} INSERT INTO "project_member" ("id", "organization_id", "project_id", "principal_type", "principal_id", "role") SELECT 'other-' || i, 'twice', 'twice-project', 'member', 'other-' || i, 'reporter' FROM n`,
      ),
      env.DB.prepare(
        `${COUNTER} INSERT INTO "org_project_member" ("id", "organization_id", "principal_type", "principal_id", "role") SELECT 'other-' || i, 'twice', 'member', 'other-' || i, 'reporter' FROM n`,
      ),
    ]);

    const { results, meta } = await env.DB.prepare(statement("AS all_projects_role")).all();
    expect(results).toMatchObject([
      { id: "second", role: "owner", project_roles: null, all_projects_role: null },
      { id: "first", role: "member", project_roles: "twice-project=maintainer" },
    ]);
    expect(meta.rows_read).toBeLessThan(100);
  });
});
