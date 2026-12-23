import { toBase64 } from "@better-update/encoding";
import { env } from "cloudflare:workers";

import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker, statusOf } from "../helpers/e2e-worker-pool";

// Vault writes re-key rows in place. A write that reaches one row too many, in
// this organization or the next, destroys the only copy of a data key.

const { get, post } = setupE2EWorker();

const opaque = () => toBase64(crypto.getRandomValues(new Uint8Array(48)));

interface VaultSeed {
  readonly recovery: string;
  readonly revisions: readonly [string, string];
}

/** A vault at version 1 with one recovery key and two shared env values. */
const seedVault = async (
  organizationId: string,
  { isEnvForked }: { readonly isEnvForked: boolean },
): Promise<VaultSeed> => {
  const recovery = crypto.randomUUID();
  const revisions = [crypto.randomUUID(), crypto.randomUUID()] as const;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "org_vaults" ("organization_id", "vault_version", "env_vault_version", "env_vault_cutover_at") VALUES (?, 1, 1, ?)`,
    ).bind(organizationId, isEnvForked ? "2026-01-01T00:00:00.000Z" : null),
    env.DB.prepare(
      `INSERT INTO "user_encryption_keys" ("id", "organization_id", "kind", "public_key", "label", "fingerprint") VALUES (?, ?, 'recovery', ?, 'Recovery', ?)`,
    ).bind(recovery, organizationId, `age1${recovery}`, `SHA256:${recovery}`),
    env.DB.prepare(
      `INSERT INTO "org_vault_key_wraps" ("organization_id", "vault_version", "user_encryption_key_id", "wrapped_key") VALUES (?, 1, ?, ?)`,
    ).bind(organizationId, recovery, opaque()),
    ...(isEnvForked
      ? [
          env.DB.prepare(
            `INSERT INTO "org_env_vault_key_wraps" ("organization_id", "env_vault_version", "recipient_kind", "recipient_id", "wrapped_key") VALUES (?, 1, 'recovery', ?, ?)`,
          ).bind(organizationId, recovery, opaque()),
        ]
      : []),
    ...revisions.flatMap((revision, index) => {
      const variable = crypto.randomUUID();
      return [
        env.DB.prepare(
          `INSERT INTO "env_vars" ("id", "organization_id", "scope", "environment", "key", "visibility", "current_revision_id") VALUES (?, ?, 'global', 'production', ?, 'sensitive', ?)`,
        ).bind(variable, organizationId, `SHARED_${index}`, revision),
        env.DB.prepare(
          `INSERT INTO "env_var_revisions" ("id", "env_var_id", "organization_id", "revision_number", "value_ciphertext", "wrapped_dek", "vault_version") VALUES (?, ?, ?, 1, ?, ?, 1)`,
        ).bind(revision, variable, organizationId, opaque(), opaque()),
      ];
    }),
  ]);
  return { recovery, revisions };
};

/** Everything a vault write could touch in one organization. */
const vaultRows = async (organizationId: string) => {
  const results = await env.DB.batch(
    ["org_vaults", "org_vault_key_wraps", "org_env_vault_key_wraps", "env_var_revisions"].map(
      (table) =>
        env.DB.prepare(`SELECT * FROM "${table}" WHERE "organization_id" = ?`).bind(organizationId),
    ),
  );
  return results.map(({ results: rows }) => rows);
};

const deksOf = async (organizationId: string) => {
  const { results } = await env.DB.prepare(
    `SELECT "id" AS "credentialId", "wrapped_dek" AS "wrappedDek", "vault_version" AS "vaultVersion" FROM "env_var_revisions" WHERE "organization_id" = ? ORDER BY "id"`,
  )
    .bind(organizationId)
    .all<{ credentialId: string; wrappedDek: string; vaultVersion: number }>();
  return results;
};

/** The keys that were sent, as {@link deksOf} reads them back. */
const deksAt = (
  vaultVersion: number,
  deks: readonly { readonly credentialId: string; readonly wrappedDek: string }[],
) =>
  deks
    .map(({ credentialId, wrappedDek }) => ({ credentialId, wrappedDek, vaultVersion }))
    .toSorted((left, right) => (left.credentialId < right.credentialId ? -1 : 1));

const rekey = ({ recovery, revisions }: VaultSeed) => ({
  wraps: [{ recipientKind: "recovery", recipientId: recovery, wrappedKey: opaque() }],
  envDeks: revisions.map((credentialId) => ({ credentialId, wrappedDek: opaque() })),
});

const registerDevice = async (actor: { readonly cookie: string }) => {
  const id = crypto.randomUUID();
  const response = await post(
    "/api/encryption-keys",
    { kind: "device", publicKey: `age1${id}`, label: "Laptop", fingerprint: `SHA256:${id}` },
    actor,
  );
  expect(response.status).toBe(201);
  const { id: keyId } = await response.json<{ id: string }>();
  return keyId;
};

/** Grant one key both vaults; what the two requests answered. */
const grant = async (actor: { readonly cookie: string }, keyId: string) => {
  const vault = await post(
    "/api/vault/wraps",
    { vaultVersion: 1, wrap: { userEncryptionKeyId: keyId, wrappedKey: opaque() } },
    actor,
  );
  const envVault = await post(
    "/api/env-vault/wraps",
    {
      envVaultVersion: 1,
      wrap: { recipientKind: "device", recipientId: keyId, wrappedKey: opaque() },
    },
    actor,
  );
  return [vault.status, envVault.status];
};

describe("a vault write stays in its own organization and row", () => {
  it("the env cutover gives each value its own key and leaves the neighbour alone", async () => {
    const ours = await createOrg("cutover-ours");
    const theirs = await createOrg("cutover-theirs");
    const seed = await seedVault(ours.organizationId, { isEnvForked: false });
    await seedVault(theirs.organizationId, { isEnvForked: false });
    const neighbour = await vaultRows(theirs.organizationId);

    const body = rekey(seed);
    const cutover = await post("/api/env-vault/cutover", body, ours.owner);
    expect(cutover.status).toBe(200);
    await expect(deksOf(ours.organizationId)).resolves.toStrictEqual(deksAt(1, body.envDeks));
    await expect(vaultRows(theirs.organizationId)).resolves.toStrictEqual(neighbour);

    // One way: a second cutover would re-key values under a key nobody holds.
    const cut = await vaultRows(ours.organizationId);
    const again = await post("/api/env-vault/cutover", rekey(seed), ours.owner);
    expect(again.status).toBe(409);
    await expect(vaultRows(ours.organizationId)).resolves.toStrictEqual(cut);
  });

  it("an env rotation does too, and refuses a stale or partial one", async () => {
    const ours = await createOrg("rotate-ours");
    const theirs = await createOrg("rotate-theirs");
    const seed = await seedVault(ours.organizationId, { isEnvForked: true });
    await seedVault(theirs.organizationId, { isEnvForked: true });
    const [neighbour, before] = [
      await vaultRows(theirs.organizationId),
      await vaultRows(ours.organizationId),
    ];
    const body = rekey(seed);
    const [wrap] = body.wraps;

    const refused = [
      { ...body, fromVersion: 2 },
      { ...body, fromVersion: 1, envDeks: body.envDeks.slice(1) },
      { ...body, fromVersion: 1, wraps: [wrap, wrap] },
    ];
    const statuses = await Promise.all(
      refused.map(async (payload) => statusOf(post("/api/env-vault/rotate", payload, ours.owner))),
    );
    expect(statuses).toStrictEqual([409, 400, 400]);
    await expect(vaultRows(ours.organizationId)).resolves.toStrictEqual(before);

    const rotated = await post("/api/env-vault/rotate", { ...body, fromVersion: 1 }, ours.owner);
    expect(rotated.status).toBe(200);
    await expect(deksOf(ours.organizationId)).resolves.toStrictEqual(deksAt(2, body.envDeks));
    await expect(vaultRows(theirs.organizationId)).resolves.toStrictEqual(neighbour);
  });

  it("the vault lists only what belongs to the organization", async () => {
    const ours = await createOrg("list-ours");
    const theirs = await createOrg("list-theirs");
    const seed = await seedVault(ours.organizationId, { isEnvForked: true });
    const foreign = await seedVault(theirs.organizationId, { isEnvForked: true });

    const wraps = await get("/api/env-vault/wraps", ours.owner);
    const { recipients } = await wraps.json<{ recipients: { recipientId: string }[] }>();
    expect(recipients.map(({ recipientId }) => recipientId)).toStrictEqual([seed.recovery]);
    const listed = await get("/api/env-vault/credential-deks", ours.owner);
    const { deks } = await listed.json<{ deks: { credentialId: string }[] }>();
    expect(deks.map(({ credentialId }) => credentialId).toSorted()).toStrictEqual(
      [...seed.revisions].toSorted(),
    );
    const own = await get(`/api/env-vault/wraps/recovery/${seed.recovery}`, ours.owner);
    expect(own.status).toBe(200);
    await expect(
      statusOf(get(`/api/env-vault/wraps/recovery/${foreign.recovery}`, ours.owner)),
    ).resolves.toBe(404);
    await expect(statusOf(get(`/api/vault/wraps/${foreign.recovery}`, ours.owner))).resolves.toBe(
      404,
    );
  });
});

describe("who may be granted a vault", () => {
  it("never a key of somebody outside the organization", async () => {
    const ours = await createOrg("grant-ours");
    const theirs = await createOrg("grant-theirs");
    await seedVault(ours.organizationId, { isEnvForked: true });
    await seedVault(theirs.organizationId, { isEnvForked: true });
    const stranger = await registerDevice(theirs.owner);
    await expect(grant(ours.owner, stranger)).resolves.toStrictEqual([400, 400]);
  });

  it("a project maintainer links their own device and nobody else's", async () => {
    const { createProject, join, organizationId, owner } = await createOrg("grant-self");
    const projectId = await createProject("app");
    await seedVault(organizationId, { isEnvForked: true });
    const maintainer = await join("maintainer", { role: "maintainer", projectId });
    const colleague = await registerDevice(
      await join("colleague", { role: "developer", projectId }),
    );

    await expect(grant(maintainer, colleague)).resolves.toStrictEqual([403, 403]);
    await expect(grant(maintainer, await registerDevice(maintainer))).resolves.toStrictEqual([
      201, 201,
    ]);
    await expect(grant(owner, colleague)).resolves.toStrictEqual([201, 201]);
  });

  it("a member without a project reaches no vault", async () => {
    const { join, organizationId } = await createOrg("grant-none");
    const { recovery } = await seedVault(organizationId, { isEnvForked: true });
    const member = await join("plain");
    const paths = [
      "/api/vault/wraps",
      `/api/vault/wraps/${recovery}`,
      "/api/vault/credential-deks",
      "/api/env-vault/wraps",
      `/api/env-vault/wraps/recovery/${recovery}`,
      "/api/env-vault/credential-deks",
    ];
    const answers = await Promise.all(
      paths.map(async (path) => [path, await statusOf(get(path, member))]),
    );
    expect(answers).toStrictEqual(paths.map((path) => [path, 403]));
  });

  it("a maintainer cannot rotate or cut over", async () => {
    const { createProject, join, organizationId } = await createOrg("grant-rotate");
    const projectId = await createProject("app");
    const seed = await seedVault(organizationId, { isEnvForked: true });
    const maintainer = await join("maintainer", { role: "maintainer", projectId });
    const before = await vaultRows(organizationId);
    const { envDeks, wraps } = rekey(seed);
    const answers = await Promise.all([
      post("/api/env-vault/rotate", { fromVersion: 1, wraps, envDeks }, maintainer),
      post("/api/env-vault/cutover", { wraps, envDeks }, maintainer),
      post(
        "/api/vault/rotate",
        {
          fromVersion: 1,
          recipientWraps: [{ userEncryptionKeyId: seed.recovery, wrappedKey: opaque() }],
          credentialDeks: [],
        },
        maintainer,
      ),
    ]);
    expect(answers.map(({ status }) => status)).toStrictEqual([403, 403, 403]);
    await expect(vaultRows(organizationId)).resolves.toStrictEqual(before);
  });
});
