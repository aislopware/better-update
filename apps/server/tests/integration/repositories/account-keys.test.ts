import { env } from "cloudflare:workers";

import { AccountKeyRepo, AccountKeyRepoLive } from "../../../src/repositories/account-keys";
import { runWithLayerAndEnv } from "../../helpers/runtime";

const NOW = "2026-01-01T00:00:00.000Z";

const insertOrg = (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?1, ?1, ?1, ?2)`,
  ).bind(id, NOW);

const insertMember = (userId: string, organizationId: string) => [
  env.DB.prepare(
    `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES (?1, ?1, ?2, 1, ?3, ?3)`,
  ).bind(userId, `${userId}@example.com`, NOW),
  env.DB.prepare(
    `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, 'member', ?)`,
  ).bind(`member-${userId}`, organizationId, userId, NOW),
];

const insertKey = (id: string, userId: string, revokedAt: string | null) =>
  env.DB.prepare(
    `INSERT INTO "account_keys" ("id", "user_id", "age_public_key", "ed25519_public_key", "escrow_ct", "salt", "kdf_params", "fingerprint", "revoked_at") VALUES (?1, ?2, ?1, ?1, 'ct', 'salt', '{"time":1,"memory":1,"parallelism":1}', ?1, ?3)`,
  ).bind(id, userId, revokedAt);

describe("AccountKeyRepo.listActiveByOrganization", () => {
  it("returns the live keys of the organization's members only", async () => {
    await env.DB.batch([
      insertOrg("ak-org"),
      insertOrg("ak-other"),
      ...insertMember("ak-active", "ak-org"),
      ...insertMember("ak-revoked", "ak-org"),
      ...insertMember("ak-outsider", "ak-other"),
      insertKey("key-old", "ak-active", NOW),
      insertKey("key-live", "ak-active", null),
      insertKey("key-revoked", "ak-revoked", NOW),
      insertKey("key-outsider", "ak-outsider", null),
    ]);

    const keys = await runWithLayerAndEnv(
      AccountKeyRepo.use((repo) => repo.listActiveByOrganization({ organizationId: "ak-org" })),
      AccountKeyRepoLive,
      env,
    );

    expect(keys.map((key) => key.id)).toStrictEqual(["key-live"]);
  });
});
