import { Effect } from "effect";
import { sql } from "kysely";

import type { Compilable, Kysely, SqlBool } from "kysely";

import { d1Session } from "../cloudflare/context";
import { kyselyDb } from "../cloudflare/db";
import { Conflict } from "../errors";
import { bindForBatch, d1WithConstraintCheck, onMissingParent } from "./d1-helpers";

import type { DB } from "../db/schema";

// Guards that make a batch stand or fall with the state of `org_vaults`.
//
// A statement that matches no row does not roll a D1 batch back, so a guard has
// to raise an error. These write NULL to a NOT NULL version column when the
// state is wrong, and touch nothing when it is right or when the org has no
// vault. Every row sealed under a vault key must go through one of them: a row
// that lands after a rotation would be sealed under a key nobody holds.

/** Fails the statement, and with it the whole batch, when written to a version column. */
const ABORT = sql<number>`NULL`;

const isAbort = (failure: string) =>
  failure.includes("NOT NULL constraint failed: org_vaults.vault_version") ||
  failure.includes("NOT NULL constraint failed: org_vaults.env_vault_version");

export const VAULT_VERSION_STALE_MESSAGE =
  "Vault version is out of date — the vault was rotated. Re-unlock the vault and upload this credential again.";

export const ENV_VAULT_VERSION_STALE_MESSAGE =
  "Env vault version is out of date — the env vault was rotated or cut over. Re-unlock and upload again.";

export const CREDENTIAL_PARENT_GONE_MESSAGE =
  "The Apple team or certificate of this credential was deleted while it was being uploaded. Upload it again.";

export const VAULT_CHANGED_MESSAGE =
  "Values or recipients changed during the rotation; re-fetch and retry";

const ENVIRONMENT_GONE_MESSAGE =
  "The environment was renamed or deleted meanwhile, so nothing was stored. Check its name, then try again.";

/**
 * Run a batch that holds an aborting guard. A fired guard is a `Conflict` with
 * `abortMessage`, and so is an env var whose environment is gone (see
 * `environmentNameOrNull`), with a message of its own. A UNIQUE violation is one
 * with `duplicateMessage`, or stays a defect when there is none.
 */
export const runGuardedBatch = (
  queries: readonly Compilable[],
  messages: { readonly abortMessage: string; readonly duplicateMessage?: string },
): Effect.Effect<readonly D1Result[], Conflict> =>
  d1Session.pipe(
    Effect.flatMap((session) =>
      d1WithConstraintCheck(
        async () => session.batch(bindForBatch(session, queries)),
        (failure) => {
          if (isAbort(failure)) {
            return messages.abortMessage;
          }
          if (failure.includes("NOT NULL constraint failed: env_vars.environment")) {
            return ENVIRONMENT_GONE_MESSAGE;
          }
          return failure.includes("UNIQUE constraint failed")
            ? messages.duplicateMessage
            : undefined;
        },
      ),
    ),
  );

/**
 * Whether a key may still hold a vault wrap of this org: not revoked and, for a
 * device or account key, its owner still a member. For the WHERE of a wrap insert,
 * because the caller's own checks can be older than a revocation or a removal. A
 * robot's key is revoked in the batch that deletes the robot.
 */
export const isLiveRecipient = (organizationId: string, recipientId: string) => {
  const isMember = (key: string) =>
    sql<SqlBool>`EXISTS (SELECT 1 FROM "member" AS "m" WHERE "m"."organization_id" = ${organizationId} AND "m"."user_id" = ${sql.ref(`${key}.user_id`)})`;
  return sql<SqlBool>`(EXISTS (SELECT 1 FROM "user_encryption_keys" AS "k" WHERE "k"."id" = ${recipientId} AND "k"."revoked_at" IS NULL AND ("k"."user_id" IS NULL OR ${isMember("k")})) OR EXISTS (SELECT 1 FROM "account_keys" AS "a" WHERE "a"."id" = ${recipientId} AND "a"."revoked_at" IS NULL AND ${isMember("a")}))`;
};

/** The org's machine keys that no robot uses any more: none of them may keep a wrap. */
export const revokedMachineKeyIds = (db: Kysely<DB>, organizationId: string) =>
  db
    .selectFrom("user_encryption_keys")
    .select("id as user_encryption_key_id")
    .where("organization_id", "=", organizationId)
    .where("kind", "=", "machine")
    .where("revoked_at", "is not", null);

/**
 * Insert one credential row, unless the vault has moved on from the version it
 * is sealed under or the Apple team it belongs to is gone.
 */
export const insertSealedCredential = (params: {
  readonly organizationId: string;
  readonly vaultVersion: number;
  readonly insert: Compilable;
  readonly duplicateMessage: string;
}): Effect.Effect<void, Conflict> =>
  Effect.gen(function* () {
    const db = yield* kyselyDb;
    const guard = db
      .updateTable("org_vaults")
      .set({ vault_version: ABORT })
      .where("organization_id", "=", params.organizationId)
      .where("vault_version", "<>", params.vaultVersion);
    yield* runGuardedBatch([guard, params.insert], {
      abortMessage: VAULT_VERSION_STALE_MESSAGE,
      duplicateMessage: params.duplicateMessage,
    }).pipe(onMissingParent(new Conflict({ message: CREDENTIAL_PARENT_GONE_MESSAGE })));
  });

/** What an env value's DEK was wrapped under. */
interface EnvValueSeal {
  readonly vaultVersion: number;
  readonly vaultKind?: "credentials" | "env" | undefined;
}

/**
 * Aborts unless env values are written under the vault, version and state they
 * were sealed for. The version alone cannot tell the two vaults apart: both
 * count from 1. The same rules as `assertEnvVaultWriteAllowed`.
 */
const envWriteGuard = (db: Kysely<DB>, organizationId: string, seal: EnvValueSeal) =>
  db
    .updateTable("org_vaults")
    .set({ env_vault_version: ABORT })
    .where("organization_id", "=", organizationId)
    .where((eb) =>
      eb.not(
        seal.vaultKind === "env"
          ? eb.and([
              eb("env_vault_cutover_at", "is not", null),
              eb("env_vault_version", "=", seal.vaultVersion),
              eb("env_rotation_pending", "=", 0),
            ])
          : eb.and([
              eb("env_vault_cutover_at", "is", null),
              eb("vault_version", "=", seal.vaultVersion),
            ]),
      ),
    );

/** Run a batch that stores env values, unless the vault no longer matches their seal. */
export const runEnvValueWrite = (params: {
  readonly organizationId: string;
  readonly seal: EnvValueSeal;
  readonly statements: readonly Compilable[];
  readonly duplicateMessage?: string;
}): Effect.Effect<void, Conflict> =>
  Effect.gen(function* () {
    const db = yield* kyselyDb;
    yield* runGuardedBatch(
      [envWriteGuard(db, params.organizationId, params.seal), ...params.statements],
      {
        abortMessage: ENV_VAULT_VERSION_STALE_MESSAGE,
        ...(params.duplicateMessage === undefined
          ? {}
          : { duplicateMessage: params.duplicateMessage }),
      },
    );
  });

// -- Rotation ----------------------------------------------------------------

// A Kysely query inside a `sql` template brings its own parentheses. A second pair
// after IN would turn the set into a list of one: the subquery's first row.

/** `version`, or NULL when `isIncomplete`: a rotation that missed a row must not commit. */
export const versionUnless = (isIncomplete: ReturnType<typeof sql<SqlBool>>, version: number) =>
  sql<number>`CASE WHEN ${isIncomplete} THEN NULL ELSE ${version} END`;

const orgRecoveryKeyIds = (db: Kysely<DB>, organizationId: string) =>
  db
    .selectFrom("user_encryption_keys")
    .select("id")
    .where("organization_id", "=", organizationId)
    .where("kind", "=", "recovery")
    .where("revoked_at", "is", null);

/**
 * Aborts a credentials-vault rotation that names a recipient without a wrap at
 * `fromVersion`. Removing or downgrading a member deletes the wrap but keeps the
 * version, so the version check alone would let a rotation planned earlier bring
 * them back. Only a recovery key may be new: that is how one is replaced.
 */
export const rotationRecipientsGuard = (
  db: Kysely<DB>,
  params: {
    readonly organizationId: string;
    readonly fromVersion: number;
    readonly recipientIds: readonly string[];
  },
) => {
  const holders = db
    .selectFrom("org_vault_key_wraps")
    .select("user_encryption_key_id")
    .where("organization_id", "=", params.organizationId)
    .where("vault_version", "=", params.fromVersion);
  return db
    .updateTable("org_vaults")
    .set({ vault_version: ABORT })
    .where("organization_id", "=", params.organizationId)
    .where("vault_version", "=", params.fromVersion)
    .where(
      sql<SqlBool>`EXISTS (SELECT 1 FROM json_each(${JSON.stringify(params.recipientIds)}) AS "recipient" WHERE "recipient"."value" NOT IN ${holders} AND "recipient"."value" NOT IN ${orgRecoveryKeyIds(db, params.organizationId)})`,
    );
};

/**
 * Aborts a credentials-vault rotation that re-keys env values once a cutover has
 * moved them to the env vault. Both vaults count from 1, so the version on an env
 * value cannot tell the two apart.
 */
export const rotationEnvValuesGuard = (
  db: Kysely<DB>,
  params: { readonly organizationId: string; readonly fromVersion: number },
) =>
  db
    .updateTable("org_vaults")
    .set({ vault_version: ABORT })
    .where("organization_id", "=", params.organizationId)
    .where("vault_version", "=", params.fromVersion)
    .where("env_vault_cutover_at", "is not", null);

/** {@link rotationRecipientsGuard} for the env vault, whose recipients carry a kind. */
export const envRotationRecipientsGuard = (
  db: Kysely<DB>,
  params: {
    readonly organizationId: string;
    readonly fromVersion: number;
    readonly recipients: readonly {
      readonly recipientKind: string;
      readonly recipientId: string;
    }[];
  },
) => {
  const recipients = JSON.stringify(
    params.recipients.map(({ recipientKind, recipientId }) => ({ recipientKind, recipientId })),
  );
  const holder = db
    .selectFrom("org_env_vault_key_wraps as held")
    .select(sql.lit(1).as("one"))
    .where("held.organization_id", "=", params.organizationId)
    .where("held.env_vault_version", "=", params.fromVersion)
    .where(
      sql<SqlBool>`"held"."recipient_kind" = "recipient"."value" ->> 'recipientKind' AND "held"."recipient_id" = "recipient"."value" ->> 'recipientId'`,
    );
  return db
    .updateTable("org_vaults")
    .set({ env_vault_version: ABORT })
    .where("organization_id", "=", params.organizationId)
    .where("env_vault_version", "=", params.fromVersion)
    .where(
      sql<SqlBool>`EXISTS (SELECT 1 FROM json_each(${recipients}) AS "recipient" WHERE NOT EXISTS ${holder} AND NOT ("recipient"."value" ->> 'recipientKind' = 'recovery' AND "recipient"."value" ->> 'recipientId' IN ${orgRecoveryKeyIds(db, params.organizationId)}))`,
    );
};
