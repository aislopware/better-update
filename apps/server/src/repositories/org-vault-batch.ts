import { sql } from "kysely";

import type { Compilable, Kysely, SqlBool } from "kysely";

import {
  isLiveRecipient,
  revokedMachineKeyIds,
  rotationEnvValuesGuard,
  rotationRecipientsGuard,
  versionUnless,
} from "./org-vault-guard";

import type { DB } from "../db/schema";
import type { EncryptedCredentialType } from "../vault-models";

// Batch builders for the CREDENTIALS vault, extracted from `org-vault.ts` to keep
// that file under the line cap. The env-vault ones are in `org-env-vault-batch.ts`.

/** Typed allowlist of credential table names for rotation, keyed by `CredentialType`. */
const CREDENTIAL_TABLES = {
  appleDistributionCertificate: "apple_distribution_certificates",
  applePushKey: "apple_push_keys",
  applePushCertificate: "apple_push_certificates",
  applePayCertificate: "apple_pay_certificates",
  applePassTypeCertificate: "apple_pass_type_certificates",
  ascApiKey: "asc_api_keys",
  googleServiceAccountKey: "google_service_account_keys",
  androidUploadKeystore: "android_upload_keystores",
  envVarValue: "env_var_revisions",
} as const satisfies Record<EncryptedCredentialType, keyof DB>;

/**
 * Version-guarded atomic INSERT … SELECT … WHERE vault_version = guardVersion. A
 * grant (`liveOnly`) also needs a {@link isLiveRecipient}. A rotation does not: its
 * recipients must hold a wrap, which losing access deletes, and it drops the wraps
 * of revoked machine keys itself.
 */
export const insertWrapGuarded = (
  db: Kysely<DB>,
  params: {
    readonly organizationId: string;
    readonly insertVersion: number;
    readonly guardVersion: number;
    readonly userEncryptionKeyId: string;
    readonly wrappedKey: string;
    readonly now: string;
    readonly liveOnly?: boolean;
  },
) =>
  db
    .insertInto("org_vault_key_wraps")
    .columns([
      "organization_id",
      "vault_version",
      "user_encryption_key_id",
      "wrapped_key",
      "created_at",
    ])
    .expression((eb) =>
      eb
        .selectFrom("org_vaults")
        .select([
          eb.val(params.organizationId).as("organization_id"),
          eb.val(params.insertVersion).as("vault_version"),
          eb.val(params.userEncryptionKeyId).as("user_encryption_key_id"),
          eb.val(params.wrappedKey).as("wrapped_key"),
          eb.val(params.now).as("created_at"),
        ])
        .where("organization_id", "=", params.organizationId)
        .where("vault_version", "=", params.guardVersion)
        .$if(params.liveOnly === true, (query) =>
          query.where(isLiveRecipient(params.organizationId, params.userEncryptionKeyId)),
        ),
    );

/**
 * Whether any row the credentials vault covers is still at `version`: one EXISTS
 * per table, because D1 caps a compound SELECT at five terms. Env values belong to
 * this vault only until the cutover; after it their version counts the env vault.
 */
const anyCredentialAt = (organizationId: string, version: number) => {
  const { envVarValue, ...credentialTables } = CREDENTIAL_TABLES;
  const rowAtVersion = (table: string) =>
    sql<SqlBool>`EXISTS (SELECT 1 FROM ${sql.table(table)} WHERE "organization_id" = ${organizationId} AND "vault_version" = ${version})`;
  return sql<SqlBool>`${sql.join(Object.values(credentialTables).map(rowAtVersion), sql` OR `)} OR ("env_vault_cutover_at" IS NULL AND ${rowAtVersion(envVarValue)})`;
};

/**
 * Rotate the credentials-vault key. The writes match only rows at `fromVersion`,
 * and the version bump is last, so a batch that lost to a concurrent rotation
 * mutates nothing and reports 0 changes there. The states a version cannot show (a
 * recipient dropped, a credential added or the env values cut over since the caller
 * read them) abort the batch instead.
 */
export const buildRotateQueries = (
  db: Kysely<DB>,
  params: {
    readonly organizationId: string;
    readonly fromVersion: number;
    readonly newVersion: number;
    readonly recipientWraps: readonly {
      readonly userEncryptionKeyId: string;
      readonly wrappedKey: string;
    }[];
    readonly credentialDeks: readonly {
      readonly credentialType: EncryptedCredentialType;
      readonly credentialId: string;
      readonly wrappedDek: string;
    }[];
    readonly now: string;
  },
): Compilable[] => [
  // First: the old wraps it reads are deleted below.
  rotationRecipientsGuard(db, {
    organizationId: params.organizationId,
    fromVersion: params.fromVersion,
    recipientIds: params.recipientWraps.map((wrap) => wrap.userEncryptionKeyId),
  }),
  ...(params.credentialDeks.some((dek) => dek.credentialType === "envVarValue")
    ? [rotationEnvValuesGuard(db, params)]
    : []),
  ...params.recipientWraps.map((wrap) =>
    insertWrapGuarded(db, {
      organizationId: params.organizationId,
      insertVersion: params.newVersion,
      guardVersion: params.fromVersion,
      userEncryptionKeyId: wrap.userEncryptionKeyId,
      wrappedKey: wrap.wrappedKey,
      now: params.now,
    }),
  ),
  // The CLI lists whoever holds a wrap, so one that outlived its robot is named
  // here too. Refusing it would block the rotation; the new key just skips it.
  db
    .deleteFrom("org_vault_key_wraps")
    .where("organization_id", "=", params.organizationId)
    .where("vault_version", "=", params.newVersion)
    .where("user_encryption_key_id", "in", revokedMachineKeyIds(db, params.organizationId)),
  db
    .deleteFrom("org_vault_key_wraps")
    .where("organization_id", "=", params.organizationId)
    .where("vault_version", "=", params.fromVersion),
  ...params.credentialDeks.map((dek) =>
    db
      .updateTable(CREDENTIAL_TABLES[dek.credentialType])
      .set({
        wrapped_dek: dek.wrappedDek,
        vault_version: params.newVersion,
        updated_at: params.now,
      })
      .where("id", "=", dek.credentialId)
      .where("organization_id", "=", params.organizationId)
      .where("vault_version", "=", params.fromVersion),
  ),
  db
    .updateTable("org_vaults")
    // A rotation re-keys the vault, so it also clears any pending-rotation
    // flag set by a member removal/downgrade — this is the resolution.
    .set({
      vault_version: versionUnless(
        anyCredentialAt(params.organizationId, params.fromVersion),
        params.newVersion,
      ),
      updated_at: params.now,
      rotation_pending: 0,
      rotation_pending_since: null,
      rotation_pending_reason: null,
    })
    .where("organization_id", "=", params.organizationId)
    .where("vault_version", "=", params.fromVersion),
];
