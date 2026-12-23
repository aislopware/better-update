import { env } from "cloudflare:workers";
import { Effect, Layer, Result } from "effect";

import {
  AndroidUploadKeystoreRepo,
  AndroidUploadKeystoreRepoLive,
} from "../../../src/repositories/android-upload-keystores";
import {
  AppleDistributionCertificateRepo,
  AppleDistributionCertificateRepoLive,
} from "../../../src/repositories/apple-distribution-certificates";
import {
  ApplePassTypeCertificateRepo,
  ApplePassTypeCertificateRepoLive,
} from "../../../src/repositories/apple-pass-type-certificates";
import {
  ApplePayCertificateRepo,
  ApplePayCertificateRepoLive,
} from "../../../src/repositories/apple-pay-certificates";
import {
  ApplePushCertificateRepo,
  ApplePushCertificateRepoLive,
} from "../../../src/repositories/apple-push-certificates";
import { ApplePushKeyRepo, ApplePushKeyRepoLive } from "../../../src/repositories/apple-push-keys";
import { AscApiKeyRepo, AscApiKeyRepoLive } from "../../../src/repositories/asc-api-keys";
import { EnvVarRepo, EnvVarRepoLive } from "../../../src/repositories/env-vars";
import {
  GoogleServiceAccountKeyRepo,
  GoogleServiceAccountKeyRepoLive,
} from "../../../src/repositories/google-service-account-keys";
import { OrgEnvVaultRepo, OrgEnvVaultRepoLive } from "../../../src/repositories/org-env-vault";
import { OrgVaultRepo, OrgVaultRepoLive } from "../../../src/repositories/org-vault";
import { runResultWithLayerAndEnv, runWithLayerAndEnv } from "../../helpers/runtime";

import type { Conflict } from "../../../src/errors";
import type { InsertParams } from "../../../src/repositories/env-vars-sql";

// Writes that overlap a vault rotation, in both orders: after the rotation
// committed, and between the caller's reads and the rotation's batch.

const REPOS = Layer.mergeAll(
  AndroidUploadKeystoreRepoLive,
  AppleDistributionCertificateRepoLive,
  ApplePassTypeCertificateRepoLive,
  ApplePayCertificateRepoLive,
  ApplePushCertificateRepoLive,
  ApplePushKeyRepoLive,
  AscApiKeyRepoLive,
  EnvVarRepoLive,
  GoogleServiceAccountKeyRepoLive,
  OrgEnvVaultRepoLive,
  OrgVaultRepoLive,
);
type Repos = Layer.Success<typeof REPOS>;

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, Repos>) =>
  runWithLayerAndEnv(effect, REPOS, env);

const expectConflict = async <Ret, Err>(effect: Effect.Effect<Ret, Err, Repos>) => {
  const result = await runResultWithLayerAndEnv(effect, REPOS, env);
  expect(Result.isFailure(result) ? result.failure : result).toMatchObject({ _tag: "Conflict" });
};

const NOW = "2026-05-01T00:00:00Z";
const sql = async (query: string, ...values: readonly (string | number | null)[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();

const orgKey = async (id: string, org: string, kind: "recovery" | "machine") =>
  sql(
    `INSERT INTO "user_encryption_keys" ("id", "organization_id", "kind", "public_key", "label", "fingerprint") VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    org,
    kind,
    `age1${id}`,
    id,
    `SHA256:${id}`,
  );

/** A device key `<org>-d` and its owner `<org>-u`, a member of the org. */
const memberDevice = async (org: string) => {
  await sql(
    `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES (?, 'User', ?, 1, ?, ?)`,
    `${org}-u`,
    `${org}@example.com`,
    NOW,
    NOW,
  );
  await sql(
    `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, 'admin', ?)`,
    `${org}-mem`,
    org,
    `${org}-u`,
    NOW,
  );
  await sql(
    `INSERT INTO "user_encryption_keys" ("id", "user_id", "kind", "public_key", "label", "fingerprint") VALUES (?, ?, 'device', ?, 'Device', ?)`,
    `${org}-d`,
    `${org}-u`,
    `age1${org}-d`,
    `SHA256:${org}-d`,
  );
};

/** An org whose vaults, at version 1, are wrapped to a recovery key and a member's device. */
const vaultOrg = async (org: string, options?: { readonly cutOver: boolean }) => {
  await sql(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
    org,
    org,
    org,
    NOW,
  );
  await orgKey(`${org}-r`, org, "recovery");
  await memberDevice(org);
  await run(
    Effect.gen(function* () {
      const repo = yield* OrgVaultRepo;
      yield* repo.bootstrap({
        organizationId: org,
        wraps: [
          { userEncryptionKeyId: `${org}-r`, wrappedKey: "r-v1" },
          { userEncryptionKeyId: `${org}-d`, wrappedKey: "d-v1" },
        ],
        envWraps: [
          { recipientKind: "recovery", recipientId: `${org}-r`, wrappedKey: "er-v1" },
          { recipientKind: "device", recipientId: `${org}-d`, wrappedKey: "ed-v1" },
        ],
        now: NOW,
      });
    }),
  );
  if (options?.cutOver === false) {
    await sql(
      `UPDATE "org_vaults" SET "env_vault_cutover_at" = NULL WHERE "organization_id" = ?`,
      org,
    );
    await sql(`DELETE FROM "org_env_vault_key_wraps" WHERE "organization_id" = ?`, org);
  }
};

const vaultOf = async (org: string) =>
  run(
    Effect.gen(function* () {
      const repo = yield* OrgVaultRepo;
      return yield* repo.getVault({ organizationId: org });
    }),
  );

const wrapsOf = async (org: string) => {
  const { results } = await env.DB.prepare(
    `SELECT 'credentials' AS "vault", "wrapped_key" AS "key" FROM "org_vault_key_wraps" WHERE "organization_id" = ?1 UNION ALL SELECT 'env', "wrapped_key" FROM "org_env_vault_key_wraps" WHERE "organization_id" = ?1 ORDER BY 1, 2`,
  )
    .bind(org)
    .all<{ vault: string; key: string }>();
  return results.map((row) => row.key);
};
const V1_WRAPS = ["d-v1", "r-v1", "ed-v1", "er-v1"];

const insertKeystore = (org: string, id: string, vaultVersion: number) =>
  Effect.gen(function* () {
    const repo = yield* AndroidUploadKeystoreRepo;
    yield* repo.insert({
      id,
      organizationId: org,
      name: null,
      keyAlias: "alias",
      r2Key: `r2/${id}`,
      wrappedDek: "dek-v1",
      vaultVersion,
      md5Fingerprint: null,
      sha1Fingerprint: null,
      sha256Fingerprint: null,
      keystoreType: null,
      validUntil: "2036-01-01T00:00:00Z",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

const versionsIn = async (table: "android_upload_keystores" | "env_var_revisions", org: string) => {
  const { results } = await env.DB.prepare(
    `SELECT "id", "wrapped_dek" AS "dek", "vault_version" AS "version" FROM "${table}" WHERE "organization_id" = ? ORDER BY "id"`,
  )
    .bind(org)
    .all<{ id: string; dek: string; version: number }>();
  return results;
};

const envValue = (
  org: string,
  key: string,
  revisionId: string,
  seal: { readonly vaultVersion: number; readonly vaultKind?: "credentials" | "env" },
): InsertParams => ({
  organizationId: org,
  projectId: null,
  scope: "global",
  environment: "production",
  key,
  visibility: "plaintext",
  createdByUserId: null,
  revision: { id: revisionId, valueCiphertext: "ct", wrappedDek: "dek-v1", ...seal },
});

const importOf = ({ organizationId, projectId, createdByUserId, ...entry }: InsertParams) => ({
  organizationId,
  projectId,
  createdByUserId,
  entries: [entry],
});

const insertEnv = (params: InsertParams) =>
  Effect.gen(function* () {
    const repo = yield* EnvVarRepo;
    return yield* repo.insertWithRevision(params);
  });

const rotate = (
  org: string,
  overrides?: Partial<Parameters<OrgVaultRepo["Service"]["rotate"]>[0]>,
) =>
  Effect.gen(function* () {
    const repo = yield* OrgVaultRepo;
    return yield* repo.rotate({
      organizationId: org,
      fromVersion: 1,
      recipientWraps: [
        { userEncryptionKeyId: `${org}-r`, wrappedKey: "r-v2" },
        { userEncryptionKeyId: `${org}-d`, wrappedKey: "d-v2" },
      ],
      credentialDeks: [],
      now: NOW,
      ...overrides,
    });
  });

const rotateEnv = (
  org: string,
  overrides?: Partial<Parameters<OrgEnvVaultRepo["Service"]["rotateEnv"]>[0]>,
) =>
  Effect.gen(function* () {
    const repo = yield* OrgEnvVaultRepo;
    return yield* repo.rotateEnv({
      organizationId: org,
      fromVersion: 1,
      wraps: [
        { recipientKind: "recovery", recipientId: `${org}-r`, wrappedKey: "er-v2" },
        { recipientKind: "device", recipientId: `${org}-d`, wrappedKey: "ed-v2" },
      ],
      envDeks: [],
      now: NOW,
      ...overrides,
    });
  });

const removeMember = async (org: string) =>
  run(
    Effect.gen(function* () {
      const repo = yield* OrgVaultRepo;
      yield* repo.dropDeviceWrapsForUser({
        organizationId: org,
        userId: `${org}-u`,
        reason: "member-removed",
        now: NOW,
      });
    }),
  );

describe("credential inserts that lost to a rotation", () => {
  const ORG = "race-insert";
  const common = {
    organizationId: ORG,
    r2Key: "r2/late",
    wrappedDek: "dek-v1",
    vaultVersion: 1,
    isProtected: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const certificate = {
    ...common,
    appleTeamId: "team",
    serialNumber: "SN",
    validFrom: NOW,
    validUntil: "2036-01-01T00:00:00Z",
  };

  beforeAll(async () => {
    await vaultOrg(ORG);
    await run(rotate(ORG));
  });

  it.each<[string, Effect.Effect<void, unknown, Repos>]>([
    ["Android keystore", insertKeystore(ORG, "late", 1)],
    [
      "distribution certificate",
      AppleDistributionCertificateRepo.pipe(
        Effect.flatMap((repo) =>
          repo.insert({
            ...certificate,
            id: "late",
            certificateType: "IOS_DISTRIBUTION",
            developerIdIdentifier: null,
          }),
        ),
      ),
    ],
    [
      "push certificate",
      ApplePushCertificateRepo.pipe(
        Effect.flatMap((repo) =>
          repo.insert({ ...certificate, id: "late", bundleIdentifier: "com.example.app" }),
        ),
      ),
    ],
    [
      "pay certificate",
      ApplePayCertificateRepo.pipe(
        Effect.flatMap((repo) =>
          repo.insert({ ...certificate, id: "late", merchantIdentifier: "merchant.com.example" }),
        ),
      ),
    ],
    [
      "pass type certificate",
      ApplePassTypeCertificateRepo.pipe(
        Effect.flatMap((repo) =>
          repo.insert({ ...certificate, id: "late", passTypeIdentifier: "pass.com.example" }),
        ),
      ),
    ],
    [
      "push key",
      ApplePushKeyRepo.pipe(
        Effect.flatMap((repo) =>
          repo.insert({ ...common, id: "late", appleTeamId: "team", keyId: "KEY" }),
        ),
      ),
    ],
    [
      "ASC API key",
      AscApiKeyRepo.pipe(
        Effect.flatMap((repo) =>
          repo.insert({
            ...common,
            id: "late",
            appleTeamId: null,
            keyId: "KEY",
            issuerId: null,
            name: "Key",
            roles: "[]",
          }),
        ),
      ),
    ],
    [
      "Google service account key",
      GoogleServiceAccountKeyRepo.pipe(
        Effect.flatMap((repo) =>
          repo.insert({
            ...common,
            id: "late",
            clientEmail: "ci@example.com",
            privateKeyId: "key",
            googleProjectId: "project",
            clientId: "client",
          }),
        ),
      ),
    ],
  ])("refuses a late %s", async (_name, insert) => {
    // No Apple team exists, so without the guard the FK would fail these instead.
    await expectConflict(insert);
  });

  it("stores nothing for the late insert and accepts the current version", async () => {
    await run(insertKeystore(ORG, "current", 2));
    await expect(versionsIn("android_upload_keystores", ORG)).resolves.toMatchObject([
      { id: "current", version: 2 },
    ]);
    await expect(vaultOf(ORG)).resolves.toMatchObject({ vaultVersion: 2 });
  });

  it("still accepts an org that has no vault", async () => {
    await sql(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES ('race-none', 'n', 'race-none', ?)`,
      NOW,
    );
    await run(insertKeystore("race-none", "none", 7));
    await expect(versionsIn("android_upload_keystores", "race-none")).resolves.toHaveLength(1);
  });
});

describe("grants that lost to a revocation", () => {
  /** Grant both vaults to a key, as a request does that has already checked it. */
  const grant = (
    org: string,
    recipientKind: "machine" | "device",
    id: string,
  ): readonly Effect.Effect<unknown, Conflict, Repos>[] => [
    OrgVaultRepo.use((repo) =>
      repo.addWrap({
        organizationId: org,
        vaultVersion: 1,
        userEncryptionKeyId: id,
        wrappedKey: "late",
        now: NOW,
      }),
    ),
    OrgEnvVaultRepo.use((repo) =>
      repo.addEnvWrap({
        organizationId: org,
        envVaultVersion: 1,
        recipientKind,
        recipientId: id,
        wrappedKey: "late",
        now: NOW,
      }),
    ),
  ];

  it("stores nothing for a key revoked since it was read", async () => {
    await vaultOrg("race-revoked");
    await orgKey("race-revoked-m", "race-revoked", "machine");
    await sql(
      `UPDATE "user_encryption_keys" SET "revoked_at" = ? WHERE "id" = 'race-revoked-m'`,
      NOW,
    );

    await Promise.all(grant("race-revoked", "machine", "race-revoked-m").map(expectConflict));
    await expect(wrapsOf("race-revoked")).resolves.toStrictEqual(V1_WRAPS);
  });

  it("stores nothing for a person removed since they were read", async () => {
    await vaultOrg("race-left");
    await sql(
      `INSERT INTO "account_keys" ("id", "user_id", "age_public_key", "ed25519_public_key", "escrow_ct", "salt", "kdf_params", "fingerprint") VALUES ('race-left-a', 'race-left-u', 'age1race-left-a', 'ed', 'escrow', 'salt', '{}', 'SHA256:race-left-a')`,
    );
    const grantAccount = OrgEnvVaultRepo.use((repo) =>
      repo.addEnvWrap({
        organizationId: "race-left",
        envVaultVersion: 1,
        recipientKind: "account",
        recipientId: "race-left-a",
        wrappedKey: "late",
        now: NOW,
      }),
    );
    await sql(`DELETE FROM "org_vault_key_wraps" WHERE "user_encryption_key_id" = 'race-left-d'`);
    await sql(`DELETE FROM "org_env_vault_key_wraps" WHERE "recipient_id" = 'race-left-d'`);
    await sql(`DELETE FROM "member" WHERE "organization_id" = 'race-left'`);

    await Promise.all(grant("race-left", "device", "race-left-d").map(expectConflict));
    await expectConflict(grantAccount);
    await expect(wrapsOf("race-left")).resolves.toStrictEqual(["r-v1", "er-v1"]);

    // Back in the organization, both keys may be granted again.
    await sql(
      `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES ('race-left-back', 'race-left', 'race-left-u', 'admin', ?)`,
      NOW,
    );
    await run(Effect.all([...grant("race-left", "device", "race-left-d"), grantAccount]));
    await expect(wrapsOf("race-left")).resolves.toStrictEqual([
      "late",
      "r-v1",
      "er-v1",
      "late",
      "late",
    ]);
  });

  it("finds the wraps that a revoked machine key still holds", async () => {
    await vaultOrg("race-stray");
    await orgKey("race-stray-m", "race-stray", "machine");
    await orgKey("race-stray-live", "race-stray", "machine");
    await Promise.all(
      ["race-stray-m", "race-stray-live"].map(async (id) =>
        run(Effect.all(grant("race-stray", "machine", id))),
      ),
    );
    await sql(
      `UPDATE "user_encryption_keys" SET "revoked_at" = ? WHERE "id" = 'race-stray-m'`,
      NOW,
    );
    const drop = async () =>
      run(
        OrgVaultRepo.use((repo) =>
          repo.dropRevokedMachineWraps({ organizationId: "race-stray", reason: "test", now: NOW }),
        ),
      );

    await expect(drop()).resolves.toStrictEqual(["race-stray-m"]);
    await expect(wrapsOf("race-stray")).resolves.toStrictEqual([
      "d-v1",
      "late",
      "r-v1",
      "ed-v1",
      "er-v1",
      "late",
    ]);
    await expect(vaultOf("race-stray")).resolves.toMatchObject({
      rotationPending: true,
      envRotationPending: true,
    });
    await expect(drop()).resolves.toStrictEqual([]);
  });

  it("rotates without a wrap for the revoked machine key it is given", async () => {
    await vaultOrg("race-rotate-stray");
    await orgKey("race-rotate-stray-m", "race-rotate-stray", "machine");
    await run(Effect.all(grant("race-rotate-stray", "machine", "race-rotate-stray-m")));
    await sql(
      `UPDATE "user_encryption_keys" SET "revoked_at" = ? WHERE "id" = 'race-rotate-stray-m'`,
      NOW,
    );

    await run(
      Effect.all([
        rotate("race-rotate-stray", {
          recipientWraps: [
            { userEncryptionKeyId: "race-rotate-stray-r", wrappedKey: "r-v2" },
            { userEncryptionKeyId: "race-rotate-stray-m", wrappedKey: "m-v2" },
          ],
        }),
        rotateEnv("race-rotate-stray", {
          wraps: [
            { recipientKind: "recovery", recipientId: "race-rotate-stray-r", wrappedKey: "er-v2" },
            { recipientKind: "machine", recipientId: "race-rotate-stray-m", wrappedKey: "em-v2" },
          ],
        }),
      ]),
    );
    await expect(wrapsOf("race-rotate-stray")).resolves.toStrictEqual(["r-v2", "er-v2"]);
    await expect(vaultOf("race-rotate-stray")).resolves.toMatchObject({
      vaultVersion: 2,
      envVaultVersion: 2,
      rotationPending: false,
      envRotationPending: false,
    });
  });

  it("cuts the env vault over without a key revoked since it was read", async () => {
    await vaultOrg("race-cut-revoked", { cutOver: false });
    await orgKey("race-cut-revoked-m", "race-cut-revoked", "machine");
    await sql(
      `UPDATE "user_encryption_keys" SET "revoked_at" = ? WHERE "id" = 'race-cut-revoked-m'`,
      NOW,
    );
    await run(
      OrgEnvVaultRepo.use((repo) =>
        repo.cutover({
          organizationId: "race-cut-revoked",
          wraps: [
            { recipientKind: "recovery", recipientId: "race-cut-revoked-r", wrappedKey: "er-v1" },
            { recipientKind: "machine", recipientId: "race-cut-revoked-m", wrappedKey: "late" },
          ],
          envDeks: [],
          now: NOW,
        }),
      ),
    );
    await expect(wrapsOf("race-cut-revoked")).resolves.toStrictEqual(["d-v1", "r-v1", "er-v1"]);
  });
});

describe("credentials-vault rotation", () => {
  it("changes nothing when a credential was added after the coverage read", async () => {
    await vaultOrg("race-cv");
    await run(insertKeystore("race-cv", "cv-known", 1));
    await run(insertKeystore("race-cv", "cv-added", 1));

    await expectConflict(
      rotate("race-cv", {
        credentialDeks: [
          {
            credentialType: "androidUploadKeystore",
            credentialId: "cv-known",
            wrappedDek: "dek-v2",
          },
        ],
      }),
    );

    await expect(wrapsOf("race-cv")).resolves.toStrictEqual(V1_WRAPS);
    await expect(versionsIn("android_upload_keystores", "race-cv")).resolves.toStrictEqual([
      { id: "cv-added", dek: "dek-v1", version: 1 },
      { id: "cv-known", dek: "dek-v1", version: 1 },
    ]);
    await expect(vaultOf("race-cv")).resolves.toMatchObject({ vaultVersion: 1 });
  });

  it("covers env values only until the cutover", async () => {
    await vaultOrg("race-forked");
    await run(
      insertEnv(envValue("race-forked", "A", "fk-1", { vaultVersion: 1, vaultKind: "env" })),
    );
    await expect(run(rotate("race-forked"))).resolves.toMatchObject({ vaultVersion: 2 });

    await vaultOrg("race-legacy", { cutOver: false });
    await run(insertEnv(envValue("race-legacy", "A", "lg-1", { vaultVersion: 1 })));
    await expectConflict(rotate("race-legacy"));
  });

  it("does not re-key env values that a cutover took since they were read", async () => {
    await vaultOrg("race-taken", { cutOver: false });
    await run(insertEnv(envValue("race-taken", "A", "tk-1", { vaultVersion: 1 })));
    await run(
      Effect.gen(function* () {
        const repo = yield* OrgEnvVaultRepo;
        yield* repo.cutover({
          organizationId: "race-taken",
          wraps: [{ recipientKind: "recovery", recipientId: "race-taken-r", wrappedKey: "er-v1" }],
          envDeks: [{ credentialId: "tk-1", wrappedDek: "dek-env" }],
          now: NOW,
        });
      }),
    );

    await expectConflict(
      rotate("race-taken", {
        credentialDeks: [
          { credentialType: "envVarValue", credentialId: "tk-1", wrappedDek: "dek-v2" },
        ],
      }),
    );

    await expect(versionsIn("env_var_revisions", "race-taken")).resolves.toStrictEqual([
      { id: "tk-1", dek: "dek-env", version: 1 },
    ]);
    await expect(wrapsOf("race-taken")).resolves.toStrictEqual(["d-v1", "r-v1", "er-v1"]);
    await expect(vaultOf("race-taken")).resolves.toMatchObject({
      vaultVersion: 1,
      envVaultVersion: 1,
    });
    // The retry, without the env values, goes through.
    await expect(run(rotate("race-taken"))).resolves.toMatchObject({ vaultVersion: 2 });
  });

  it("re-keys env values while they still belong to the credentials vault", async () => {
    await vaultOrg("race-owned", { cutOver: false });
    await run(insertEnv(envValue("race-owned", "A", "ow-1", { vaultVersion: 1 })));
    const credentialDeks = [
      { credentialType: "envVarValue", credentialId: "ow-1", wrappedDek: "dek-v2" } as const,
    ];
    await expect(run(rotate("race-owned", { credentialDeks }))).resolves.toMatchObject({
      vaultVersion: 2,
    });
    await expect(versionsIn("env_var_revisions", "race-owned")).resolves.toStrictEqual([
      { id: "ow-1", dek: "dek-v2", version: 2 },
    ]);
  });

  it("does not bring back a member removed since the recipients were read", async () => {
    await vaultOrg("race-gone");
    await removeMember("race-gone");

    await expectConflict(rotate("race-gone"));

    await expect(vaultOf("race-gone")).resolves.toMatchObject({
      vaultVersion: 1,
      rotationPending: true,
    });
    await expect(wrapsOf("race-gone")).resolves.toStrictEqual(["r-v1", "er-v1"]);
  });

  it("keeps every current holder", async () => {
    await vaultOrg("race-keep");
    const machines = ["race-keep-m1", "race-keep-m2", "race-keep-m3"];
    await Promise.all(machines.map(async (id) => orgKey(id, "race-keep", "machine")));
    await run(
      Effect.gen(function* () {
        const repo = yield* OrgVaultRepo;
        const envRepo = yield* OrgEnvVaultRepo;
        yield* Effect.forEach(
          machines,
          (id) =>
            Effect.all([
              repo.addWrap({
                organizationId: "race-keep",
                vaultVersion: 1,
                userEncryptionKeyId: id,
                wrappedKey: "m-v1",
                now: NOW,
              }),
              envRepo.addEnvWrap({
                organizationId: "race-keep",
                envVaultVersion: 1,
                recipientKind: "machine",
                recipientId: id,
                wrappedKey: "em-v1",
                now: NOW,
              }),
            ]),
          { discard: true },
        );
      }),
    );
    const keyIds = ["race-keep-d", ...machines, "race-keep-r"];
    const recipientWraps = keyIds.map((userEncryptionKeyId) => ({
      userEncryptionKeyId,
      wrappedKey: "k-v2",
    }));
    await expect(run(rotate("race-keep", { recipientWraps }))).resolves.toMatchObject({
      vaultVersion: 2,
    });
    const wraps = machines.map((recipientId) => ({
      recipientKind: "machine" as const,
      recipientId,
      wrappedKey: "ek-v2",
    }));
    await expect(run(rotateEnv("race-keep", { wraps }))).resolves.toMatchObject({
      envVaultVersion: 2,
    });
    await expect(wrapsOf("race-keep")).resolves.toStrictEqual([
      ...keyIds.map(() => "k-v2"),
      ...wraps.map(() => "ek-v2"),
    ]);
  });

  it("lets a new recovery key in, but not a revoked one or a new machine key", async () => {
    await vaultOrg("race-new");
    await orgKey("race-new-r2", "race-new", "recovery");
    await orgKey("race-new-m", "race-new", "machine");
    const withKey = (id: string) =>
      rotate("race-new", { recipientWraps: [{ userEncryptionKeyId: id, wrappedKey: "new-v2" }] });

    await expectConflict(withKey("race-new-m"));
    await sql(`UPDATE "user_encryption_keys" SET "revoked_at" = ? WHERE "id" = 'race-new-r2'`, NOW);
    await expectConflict(withKey("race-new-r2"));
    await sql(`UPDATE "user_encryption_keys" SET "revoked_at" = NULL WHERE "id" = 'race-new-r2'`);
    await expect(run(withKey("race-new-r2"))).resolves.toMatchObject({ vaultVersion: 2 });
  });
});

describe("env-vault rotation and cutover", () => {
  it("changes nothing when an env value was added after the coverage read", async () => {
    await vaultOrg("race-ev");
    await run(insertEnv(envValue("race-ev", "A", "ev-1", { vaultVersion: 1, vaultKind: "env" })));
    await run(insertEnv(envValue("race-ev", "B", "ev-2", { vaultVersion: 1, vaultKind: "env" })));
    const envDeks = [{ credentialId: "ev-1", wrappedDek: "dek-v2" }];

    await expectConflict(rotateEnv("race-ev", { envDeks }));
    await expect(wrapsOf("race-ev")).resolves.toStrictEqual(V1_WRAPS);
    await expect(versionsIn("env_var_revisions", "race-ev")).resolves.toStrictEqual([
      { id: "ev-1", dek: "dek-v1", version: 1 },
      { id: "ev-2", dek: "dek-v1", version: 1 },
    ]);

    const complete = [...envDeks, { credentialId: "ev-2", wrappedDek: "dek-v2" }];
    await expect(run(rotateEnv("race-ev", { envDeks: complete }))).resolves.toMatchObject({
      envVaultVersion: 2,
    });
  });

  it("does not bring back a removed member, nor trust the claimed kind", async () => {
    await vaultOrg("race-ev-gone");
    await removeMember("race-ev-gone");
    await expectConflict(rotateEnv("race-ev-gone"));
    await expectConflict(
      rotateEnv("race-ev-gone", {
        wraps: [{ recipientKind: "recovery", recipientId: "race-ev-gone-d", wrappedKey: "x" }],
      }),
    );
    await expect(vaultOf("race-ev-gone")).resolves.toMatchObject({
      envVaultVersion: 1,
      envRotationPending: true,
    });
  });

  it("does not cut over past an env value it missed", async () => {
    await vaultOrg("race-cut", { cutOver: false });
    await run(insertEnv(envValue("race-cut", "A", "cut-1", { vaultVersion: 1 })));
    await run(insertEnv(envValue("race-cut", "B", "cut-2", { vaultVersion: 1 })));
    const cutover = (ids: readonly string[]) =>
      Effect.gen(function* () {
        const repo = yield* OrgEnvVaultRepo;
        return yield* repo.cutover({
          organizationId: "race-cut",
          wraps: [{ recipientKind: "recovery", recipientId: "race-cut-r", wrappedKey: "er-v1" }],
          envDeks: ids.map((credentialId) => ({ credentialId, wrappedDek: "dek-env" })),
          now: NOW,
        });
      });

    await expectConflict(cutover(["cut-1"]));
    await expect(vaultOf("race-cut")).resolves.toMatchObject({ envVaultCutoverAt: null });
    await expect(versionsIn("env_var_revisions", "race-cut")).resolves.toMatchObject([
      { dek: "dek-v1" },
      { dek: "dek-v1" },
    ]);
    await expect(run(cutover(["cut-1", "cut-2"]))).resolves.toMatchObject({
      envVaultCutoverAt: NOW,
    });
  });
});

describe("env value writes", () => {
  const ORG = "race-env";
  const current = { vaultVersion: 1, vaultKind: "env" } as const;
  let envVarId: string;

  beforeAll(async () => {
    await vaultOrg(ORG);
    ({ id: envVarId } = await run(insertEnv(envValue(ORG, "A", "w-1", current))));
  });

  const expectAllWritesRefused = async (seal: {
    readonly vaultVersion: number;
    readonly vaultKind?: "credentials" | "env";
  }) => {
    await expectConflict(insertEnv(envValue(ORG, "NEW", "w-new", seal)));
    await expectConflict(
      Effect.gen(function* () {
        const repo = yield* EnvVarRepo;
        return yield* repo.upsertMany(importOf(envValue(ORG, "NEW", "w-new", seal)));
      }),
    );
    await expectConflict(
      Effect.gen(function* () {
        const repo = yield* EnvVarRepo;
        return yield* repo.upsertMany(importOf(envValue(ORG, "A", "w-new", seal)));
      }),
    );
    await expectConflict(
      Effect.gen(function* () {
        const repo = yield* EnvVarRepo;
        return yield* repo.addRevision({
          id: envVarId,
          createdByUserId: null,
          revision: envValue(ORG, "A", "w-new", seal).revision,
        });
      }),
    );
    // Neither a new variable nor a moved pointer is left behind.
    const { results } = await env.DB.prepare(
      `SELECT "key", "current_revision_id" AS "revision" FROM "env_vars" WHERE "organization_id" = ?`,
    )
      .bind(ORG)
      .all();
    expect(results).toStrictEqual([{ key: "A", revision: "w-1" }]);
    await expect(versionsIn("env_var_revisions", ORG)).resolves.toMatchObject([{ id: "w-1" }]);
  };

  it("are refused at another version", async () => {
    await expectAllWritesRefused({ vaultVersion: 2, vaultKind: "env" });
  });

  it("are refused when sealed under the credentials vault, though both are at version 1", async () => {
    await expectAllWritesRefused({ vaultVersion: 1, vaultKind: "credentials" });
    await expectAllWritesRefused({ vaultVersion: 1 });
  });

  it("are refused while the env vault waits for a rotation", async () => {
    await removeMember(ORG);
    await expectAllWritesRefused(current);
  });

  it("are refused as env values before the cutover", async () => {
    await vaultOrg("race-env-legacy", { cutOver: false });
    await expectConflict(insertEnv(envValue("race-env-legacy", "A", "wl-1", current)));
    await run(insertEnv(envValue("race-env-legacy", "A", "wl-1", { vaultVersion: 1 })));
  });
});
