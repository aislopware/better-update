import { env } from "cloudflare:workers";

const NOW = "2026-01-01T00:00:00.000Z";
const ORG = "omk-org";

const insertKey = (id: string, kind: "machine" | "recovery") =>
  env.DB.prepare(
    `INSERT INTO "user_encryption_keys" ("id", "organization_id", "kind", "public_key", "label", "fingerprint", "created_at") VALUES (?1, ?2, ?3, ?1, ?1, ?1, ?4)`,
  ).bind(id, ORG, kind, NOW);

const insertRobot = (keyId: string, revokedAt: string | null) =>
  env.DB.prepare(
    `INSERT INTO "robot_account" ("id", "organization_id", "project_id", "project_role", "name", "bearer_key_hash", "bearer_start", "user_encryption_key_id", "revoked_at") VALUES (?1, ?2, 'omk-project', 'developer', ?1, ?1, 'bu_robot_', ?3, ?4)`,
  ).bind(`robot-${keyId}`, ORG, keyId, revokedAt);

const wrapCredentials = (keyId: string) =>
  env.DB.prepare(
    `INSERT INTO "org_vault_key_wraps" ("organization_id", "vault_version", "user_encryption_key_id", "wrapped_key") VALUES (?, 1, ?, 'wrap')`,
  ).bind(ORG, keyId);

const wrapEnv = (keyId: string, kind: "machine" | "recovery") =>
  env.DB.prepare(
    `INSERT INTO "org_env_vault_key_wraps" ("organization_id", "env_vault_version", "recipient_kind", "recipient_id", "wrapped_key") VALUES (?, 1, ?, ?, 'wrap')`,
  ).bind(ORG, kind, keyId);

const column = async (sql: string) => {
  const { results } = await env.DB.prepare(sql).all<{ value: string }>();
  return results.map((row) => row.value);
};

describe("migration 0112: machine keys without a robot", () => {
  // The setup file already ran it on an empty database, so run it once more on
  // rows an older server could have left behind.
  beforeAll(async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?1, ?1, ?1, ?2)`,
      ).bind(ORG, NOW),
      env.DB.prepare(`INSERT INTO "org_vaults" ("organization_id") VALUES (?)`).bind(ORG),
      env.DB.prepare(
        `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES ('omk-project', ?, 'P', 'p', ?)`,
      ).bind(ORG, NOW),
      insertKey("live", "machine"),
      insertRobot("live", null),
      wrapCredentials("live"),
      wrapEnv("live", "machine"),
      insertKey("orphan-both", "machine"),
      wrapCredentials("orphan-both"),
      wrapEnv("orphan-both", "machine"),
      insertKey("orphan-env", "machine"),
      wrapEnv("orphan-env", "machine"),
      insertKey("orphan-bare", "machine"),
      insertKey("tombstone", "machine"),
      insertRobot("tombstone", NOW),
      wrapCredentials("tombstone"),
      insertKey("recovery", "recovery"),
      wrapCredentials("recovery"),
      wrapEnv("recovery", "recovery"),
    ]);
    const migration = env.TEST_MIGRATIONS.find(({ name }) => name.startsWith("0112_"));
    await env.DB.batch((migration?.queries ?? []).map((statement) => env.DB.prepare(statement)));
  });

  it("keeps only the wraps of live robots and other recipients", async () => {
    await expect(
      column(
        `SELECT "user_encryption_key_id" AS "value" FROM "org_vault_key_wraps" ORDER BY "value"`,
      ),
    ).resolves.toStrictEqual(["live", "recovery"]);
    await expect(
      column(`SELECT "recipient_id" AS "value" FROM "org_env_vault_key_wraps" ORDER BY "value"`),
    ).resolves.toStrictEqual(["live", "recovery"]);
  });

  it("revokes the orphan keys", async () => {
    await expect(
      column(
        `SELECT "id" AS "value" FROM "user_encryption_keys" WHERE "revoked_at" IS NOT NULL ORDER BY "id"`,
      ),
    ).resolves.toStrictEqual(["orphan-bare", "orphan-both", "orphan-env", "tombstone"]);
  });

  it("leaves the vaults readable", async () => {
    await expect(
      env.DB.prepare(
        `SELECT "rotation_pending", "env_rotation_pending" FROM "org_vaults" WHERE "organization_id" = ?`,
      )
        .bind(ORG)
        .first(),
    ).resolves.toStrictEqual({ rotation_pending: 0, env_rotation_pending: 0 });
  });

  it("audits each orphan that held a wrap and asks for a rotation", async () => {
    const { results } = await env.DB.prepare(
      `SELECT "organization_id", "actor_id", "actor_email", "action", "resource_type", "source", "metadata" FROM "audit_logs" ORDER BY json_extract("metadata", '$.label')`,
    ).all<{ metadata: string }>();
    const audited = results.map((row) =>
      Object.assign(row, { metadata: JSON.parse(row.metadata) }),
    );
    expect(audited).toStrictEqual(
      [
        { id: "orphan-both", credentialsVault: true, envVault: true },
        { id: "orphan-env", credentialsVault: false, envVault: true },
        { id: "tombstone", credentialsVault: true, envVault: false },
      ].map(({ id, ...vaults }) => ({
        organization_id: ORG,
        actor_id: null,
        actor_email: "migration:0112",
        action: "vault.recipient.dropped",
        resource_type: "vaultAccess",
        source: "session",
        metadata: {
          reason: "orphan-machine-key",
          droppedMachineKeyIds: [id],
          label: id,
          ...vaults,
          rotationPending: false,
          rotationRecommended: true,
        },
      })),
    );
  });

  it("removes its helper table", async () => {
    await expect(
      column(`SELECT "name" AS "value" FROM "sqlite_master" WHERE "name" LIKE 'orphan_machine%'`),
    ).resolves.toStrictEqual([]);
  });
});
