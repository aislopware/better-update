import { env } from "cloudflare:workers";

import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, post } = setupE2EWorker();

// Grants and removals that meet, and members with more devices than D1 binds
// parameters in one statement. The wrapped keys are opaque to the server.

const vaultState = async (organizationId: string) =>
  env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM "org_vault_key_wraps" WHERE "organization_id" = ?1) AS "wraps",
       (SELECT COUNT(*) FROM "org_env_vault_key_wraps" WHERE "organization_id" = ?1) AS "envWraps",
       "rotation_pending" AS "pending", "env_rotation_pending" AS "envPending"
     FROM "org_vaults" WHERE "organization_id" = ?1`,
  )
    .bind(organizationId)
    .first();

/** An organization with an empty, forked vault and one project. */
const seedVault = async (slug: string) => {
  const org = await createOrg(slug);
  const projectId = await org.createProject("app");
  await env.DB.prepare(
    `INSERT INTO "org_vaults" ("organization_id", "env_vault_cutover_at") VALUES (?, '2026-01-01T00:00:00Z')`,
  )
    .bind(org.organizationId)
    .run();
  return { ...org, projectId };
};

/** `count` devices of a member, `<member>-key-0` and up, wrapped in both vaults or in none. */
const seedDevices = async (
  organizationId: string,
  memberId: string,
  count: number,
  options: { readonly wrapped: boolean },
) => {
  const numbers = `WITH RECURSIVE "n"("i") AS (VALUES (0) UNION ALL SELECT "i" + 1 FROM "n" WHERE "i" + 1 < ${String(count)})`;
  const id = `'${memberId}-key-' || "i"`;
  await env.DB.batch(
    [
      `${numbers} INSERT INTO "user_encryption_keys" ("id", "user_id", "kind", "public_key", "label", "fingerprint") SELECT ${id}, (SELECT "user_id" FROM "member" WHERE "id" = '${memberId}'), 'device', 'age1' || ${id}, 'Device', 'SHA256:' || ${id} FROM "n"`,
      ...(options.wrapped
        ? [
            `${numbers} INSERT INTO "org_vault_key_wraps" ("organization_id", "vault_version", "user_encryption_key_id", "wrapped_key") SELECT '${organizationId}', 1, ${id}, 'wrap' FROM "n"`,
            `${numbers} INSERT INTO "org_env_vault_key_wraps" ("organization_id", "env_vault_version", "recipient_kind", "recipient_id", "wrapped_key") SELECT '${organizationId}', 1, 'device', ${id}, 'wrap' FROM "n"`,
          ]
        : []),
    ].map((statement) => env.DB.prepare(statement)),
  );
};

const grant = async (keyId: string, headers: { readonly cookie: string }) =>
  post(
    "/api/vault/wraps",
    { vaultVersion: 1, wrap: { userEncryptionKeyId: keyId, wrappedKey: "wrap" } },
    headers,
  );
const grantEnv = async (keyId: string, headers: { readonly cookie: string }) =>
  post(
    "/api/env-vault/wraps",
    {
      envVaultVersion: 1,
      wrap: { recipientKind: "device", recipientId: keyId, wrappedKey: "wrap" },
    },
    headers,
  );

describe("a grant that overlaps a change of roles", () => {
  it.each(["the member themselves", "an admin"] as const)(
    "does not outlive a downgrade when %s links the device",
    async (who) => {
      const slug = who === "an admin" ? "grant-admin" : "grant-self";
      const org = await seedVault(slug);
      const memberId = `${slug}-member-dev`;
      const dev = await org.join("dev", { role: "developer", projectId: org.projectId });
      await seedDevices(org.organizationId, memberId, 1, { wrapped: false });
      const caller = who === "an admin" ? org.owner : dev;
      // The downgrade lands after the grant's checks, and its own reconcile before
      // the wrap was there to find.
      const downgradeOnInsertInto = async (table: string) =>
        env.DB.prepare(
          `CREATE TRIGGER "downgrade" AFTER INSERT ON "${table}" BEGIN UPDATE "project_member" SET "role" = 'reporter' WHERE "principal_id" = '${memberId}'; END`,
        ).run();
      const dropDowngrade = async () => env.DB.prepare(`DROP TRIGGER "downgrade"`).run();

      await downgradeOnInsertInto("org_vault_key_wraps");
      await grant(`${memberId}-key-0`, caller);
      await dropDowngrade();
      await expect(vaultState(org.organizationId)).resolves.toMatchObject({ wraps: 0, pending: 1 });

      await env.DB.batch([
        env.DB.prepare(`UPDATE "user_encryption_keys" SET "revoked_at" = NULL WHERE "id" = ?`).bind(
          `${memberId}-key-0`,
        ),
        env.DB.prepare(
          `UPDATE "project_member" SET "role" = 'developer' WHERE "principal_id" = ?`,
        ).bind(memberId),
      ]);
      await downgradeOnInsertInto("org_env_vault_key_wraps");
      await grantEnv(`${memberId}-key-0`, caller);
      await dropDowngrade();
      await expect(vaultState(org.organizationId)).resolves.toMatchObject({
        envWraps: 0,
        envPending: 1,
      });
    },
  );

  it("is refused, and flags nothing, for a member without vault access", async () => {
    const org = await seedVault("grant-reporter");
    await org.join("rep", { role: "reporter", projectId: org.projectId });
    await seedDevices(org.organizationId, "grant-reporter-member-rep", 1, { wrapped: false });

    const responses = [
      await grant("grant-reporter-member-rep-key-0", org.owner),
      await grantEnv("grant-reporter-member-rep-key-0", org.owner),
    ];
    for (const response of responses) {
      expect(response.status).toBe(400);
      // eslint-disable-next-line no-await-in-loop -- one body at a time
      await expect(response.json()).resolves.toMatchObject({
        message: expect.stringContaining("has no vault access"),
      });
    }
    await expect(vaultState(org.organizationId)).resolves.toStrictEqual({
      wraps: 0,
      envWraps: 0,
      pending: 0,
      envPending: 0,
    });
  });
});

describe("a member with 100 linked devices", () => {
  it("can be removed and loses vault access", async () => {
    const org = await seedVault("many-removed");
    const bob = await org.join("bob", { role: "developer", projectId: org.projectId });
    await seedDevices(org.organizationId, "many-removed-member-bob", 100, { wrapped: true });

    const removed = await del("/api/members/many-removed-member-bob", org.owner);

    expect(removed.status).toBe(200);
    await expect(vaultState(org.organizationId)).resolves.toStrictEqual({
      wraps: 0,
      envWraps: 0,
      pending: 1,
      envPending: 1,
    });
    const read = await get("/api/vault/wraps/many-removed-member-bob-key-0", bob);
    expect(read.status).toBe(403);
    const live = await env.DB.prepare(
      `SELECT COUNT(*) AS "total" FROM "user_encryption_keys" WHERE "id" LIKE 'many-removed-%' AND "revoked_at" IS NULL`,
    ).first("total");
    expect(live).toBe(0);
  });

  it("loses every wrap together with their last project role", async () => {
    const org = await seedVault("many-demoted");
    await org.join("bob", { role: "developer", projectId: org.projectId });
    await seedDevices(org.organizationId, "many-demoted-member-bob", 100, { wrapped: true });

    const removed = await del(
      `/api/projects/${org.projectId}/members/many-demoted-member-bob?principalType=member`,
      org.owner,
    );

    expect(removed.status).toBe(200);
    await expect(vaultState(org.organizationId)).resolves.toStrictEqual({
      wraps: 0,
      envWraps: 0,
      pending: 1,
      envPending: 1,
    });
  });
});
