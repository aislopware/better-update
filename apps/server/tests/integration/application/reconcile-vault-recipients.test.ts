import { env } from "cloudflare:workers";
import { Effect } from "effect";

import { reconcileVaultRecipients } from "../../../src/application/reconcile-vault-recipients";
import { OrgVaultRepo, OrgVaultRepoLive } from "../../../src/repositories/org-vault";
import { runWithLayerAndEnv } from "../../helpers/runtime";

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, OrgVaultRepo>) =>
  runWithLayerAndEnv(effect, OrgVaultRepoLive, env);

const ORG = "rec-org";

const insertOrg = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, `Org ${id}`, `${id}-slug`, "2026-01-01T00:00:00Z")
    .run();

const insertUser = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES (?, ?, ?, 1, ?, ?)`,
  )
    .bind(id, `User ${id}`, `${id}@example.com`, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z")
    .run();

const insertMember = async (id: string, userId: string, role: string) =>
  env.DB.prepare(
    `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, ORG, userId, role, "2026-01-01T00:00:00Z")
    .run();

const insertDeviceKey = async (id: string, userId: string) =>
  env.DB.prepare(
    `INSERT INTO "user_encryption_keys" ("id", "user_id", "organization_id", "kind", "public_key", "label", "fingerprint", "created_at") VALUES (?, ?, NULL, 'device', ?, ?, ?, ?)`,
  )
    .bind(id, userId, `age1${id}`, `Key ${id}`, `SHA256:${id}`, "2026-01-01T00:00:00Z")
    .run();

const insertProject = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, ?, ?, '2026-01-01T00:00:00Z')`,
  )
    .bind(id, ORG, `Project ${id}`, `${id}-slug`)
    .run();

const insertProjectMember = async (projectId: string, memberId: string, role: string) =>
  env.DB.prepare(
    `INSERT INTO "project_member" ("id", "organization_id", "project_id", "principal_type", "principal_id", "role", "created_at") VALUES (?, ?, ?, 'member', ?, ?, '2026-01-01T00:00:00Z')`,
  )
    .bind(`pm-${projectId}-${memberId}`, ORG, projectId, memberId, role)
    .run();

const insertAllProjectsRole = async (memberId: string, role: string) =>
  env.DB.prepare(
    `INSERT INTO "org_project_member" ("id", "organization_id", "principal_type", "principal_id", "role", "created_at") VALUES (?, ?, 'member', ?, ?, '2026-01-01T00:00:00Z')`,
  )
    .bind(`opm-${memberId}`, ORG, memberId, role)
    .run();

const insertAccountKey = async (id: string, userId: string) =>
  env.DB.prepare(
    `INSERT INTO "account_keys" ("id", "user_id", "age_public_key", "ed25519_public_key", "escrow_ct", "salt", "kdf_params", "fingerprint") VALUES (?, ?, ?, 'ed', 'escrow', 'salt', '{}', ?)`,
  )
    .bind(id, userId, `age1${id}`, `SHA256:${id}`)
    .run();

const envRecipientIds = async () => {
  const { results } = await env.DB.prepare(
    `SELECT "recipient_id" FROM "org_env_vault_key_wraps" WHERE "organization_id" = ? ORDER BY "recipient_id"`,
  )
    .bind(ORG)
    .all<{ recipient_id: string }>();
  return results.map((row) => row.recipient_id);
};

const insertOrgKey = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "user_encryption_keys" ("id", "user_id", "organization_id", "kind", "public_key", "label", "fingerprint", "created_at") VALUES (?, NULL, ?, 'recovery', ?, ?, ?, ?)`,
  )
    .bind(id, ORG, `age1${id}`, `Key ${id}`, `SHA256:${id}`, "2026-01-01T00:00:00Z")
    .run();

const countWraps = async (userEncryptionKeyId: string) => {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM "org_vault_key_wraps" WHERE "organization_id" = ? AND "user_encryption_key_id" = ?`,
  )
    .bind(ORG, userEncryptionKeyId)
    .first<{ total: number }>();
  return row?.total ?? 0;
};

beforeAll(async () => {
  await insertOrg(ORG);
  // owner: kept via the owner root bypass.
  await insertUser("rec-u-owner");
  await insertMember("rec-m-owner", "rec-u-owner", "owner");
  await insertDeviceKey("rec-dk-owner", "rec-u-owner");
  // org admin: kept — implicit maintainer everywhere is a vault participant.
  await insertUser("rec-u-dev");
  await insertMember("rec-m-dev", "rec-u-dev", "admin");
  await insertDeviceKey("rec-dk-dev", "rec-u-dev");
  // plain member with a developer project row: kept — vault participation is
  // ≥ developer on SOME project, not org-admin.
  await insertProject("rec-p1");
  await insertUser("rec-u-projdev");
  await insertMember("rec-m-projdev", "rec-u-projdev", "member");
  await insertProjectMember("rec-p1", "rec-m-projdev", "developer");
  await insertDeviceKey("rec-dk-projdev", "rec-u-projdev");
  // member whose only role is the org-wide one: kept, and env access alone counts.
  await insertUser("rec-u-webdev");
  await insertMember("rec-m-webdev", "rec-u-webdev", "member");
  await insertAllProjectsRole("rec-m-webdev", "developer");
  await insertAccountKey("rec-ak-webdev", "rec-u-webdev");
  // web-only env access and no role left: dropped, though no device key says so.
  await insertUser("rec-u-webviewer");
  await insertMember("rec-m-webviewer", "rec-u-webviewer", "member");
  await insertAccountKey("rec-ak-webviewer", "rec-u-webviewer");
  // reporter-only member: dropped — below the participation rank everywhere.
  await insertUser("rec-u-reporter");
  await insertMember("rec-m-reporter", "rec-u-reporter", "member");
  await insertProjectMember("rec-p1", "rec-m-reporter", "reporter");
  await insertDeviceKey("rec-dk-reporter", "rec-u-reporter");
  // plain member with no project rows: dropped — no rank anywhere.
  await insertUser("rec-u-viewer");
  await insertMember("rec-m-viewer", "rec-u-viewer", "member");
  await insertDeviceKey("rec-dk-viewer", "rec-u-viewer");
  // gone: dropped — a device wrap lingering for a user who is no longer a member.
  await insertUser("rec-u-gone");
  await insertDeviceKey("rec-dk-gone", "rec-u-gone");
  // org-owned recovery key: never user-scoped, must be untouched.
  await insertOrgKey("rec-r");

  await run(
    Effect.gen(function* () {
      const vault = yield* OrgVaultRepo;
      yield* vault.bootstrap({
        organizationId: ORG,
        wraps: [
          { userEncryptionKeyId: "rec-dk-owner", wrappedKey: "w-owner" },
          { userEncryptionKeyId: "rec-dk-dev", wrappedKey: "w-dev" },
          { userEncryptionKeyId: "rec-dk-projdev", wrappedKey: "w-projdev" },
          { userEncryptionKeyId: "rec-dk-reporter", wrappedKey: "w-reporter" },
          { userEncryptionKeyId: "rec-dk-viewer", wrappedKey: "w-viewer" },
          { userEncryptionKeyId: "rec-dk-gone", wrappedKey: "w-gone" },
          { userEncryptionKeyId: "rec-r", wrappedKey: "w-recovery" },
        ],
        envWraps: [
          { recipientKind: "recovery", recipientId: "rec-r", wrappedKey: "env-recovery" },
          { recipientKind: "account", recipientId: "rec-ak-webdev", wrappedKey: "env-webdev" },
          { recipientKind: "account", recipientId: "rec-ak-webviewer", wrappedKey: "env-viewer" },
        ],
        now: "2026-05-01T00:00:00Z",
      });
    }),
  );
});

describe("reconcileVaultRecipients — D1 integration", () => {
  it("drops only recipients who lost vault access; keeps owner/vault-reader/org keys", async () => {
    const dropped = await run(
      reconcileVaultRecipients({ organizationId: ORG, reason: "downgrade-test" }),
    );

    // Dropped: the reporter-only member, the row-less members (one with only an
    // account key), and the no-longer-a-member user.
    expect([...dropped].toSorted((left, right) => left.localeCompare(right))).toStrictEqual([
      "rec-u-gone",
      "rec-u-reporter",
      "rec-u-viewer",
      "rec-u-webviewer",
    ]);
    await expect(envRecipientIds()).resolves.toStrictEqual(["rec-ak-webdev", "rec-r"]);

    // Their wraps are gone.
    await expect(countWraps("rec-dk-reporter")).resolves.toBe(0);
    await expect(countWraps("rec-dk-viewer")).resolves.toBe(0);
    await expect(countWraps("rec-dk-gone")).resolves.toBe(0);

    // Kept: owner (root bypass), org admin, the developer-on-a-project member
    // (vault participant), and the org recovery key.
    await expect(countWraps("rec-dk-owner")).resolves.toBe(1);
    await expect(countWraps("rec-dk-dev")).resolves.toBe(1);
    await expect(countWraps("rec-dk-projdev")).resolves.toBe(1);
    await expect(countWraps("rec-r")).resolves.toBe(1);

    // A recipient was dropped → the vault is flagged for rotation.
    const vault = await run(
      Effect.gen(function* () {
        const repo = yield* OrgVaultRepo;
        return yield* repo.getVault({ organizationId: ORG });
      }),
    );
    expect(vault?.rotationPending).toBe(true);
    expect(vault?.rotationPendingReason).toBe("downgrade-test");
    expect(vault?.envRotationPending).toBe(true);
  });

  it("is a no-op on a second pass (everyone left now qualifies)", async () => {
    const dropped = await run(
      reconcileVaultRecipients({ organizationId: ORG, reason: "downgrade-test-2" }),
    );
    expect(dropped).toStrictEqual([]);
  });

  it("counts an org-wide role only while the org has a project", async () => {
    await env.DB.prepare(`DELETE FROM "projects" WHERE "organization_id" = ?`).bind(ORG).run();
    const dropped = await run(
      reconcileVaultRecipients({ organizationId: ORG, reason: "last-project-deleted" }),
    );
    expect([...dropped].toSorted((left, right) => left.localeCompare(right))).toStrictEqual([
      "rec-u-projdev",
      "rec-u-webdev",
    ]);
  });
});
