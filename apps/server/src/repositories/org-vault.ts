import { toDbNull } from "@better-update/type-guards";
import { Context, Effect, Layer } from "effect";

import type { Compilable, Selectable } from "kysely";

import { d1Session } from "../cloudflare/context";
import { d1Batch, kyselyDb } from "../cloudflare/db";
import { Conflict } from "../errors";
import { bindForBatch, d1WithUniqueCheck } from "./d1-helpers";
import { buildRotateQueries, insertWrapGuarded } from "./org-vault-batch";
import { credentialDekQueries, credentialRefQueries } from "./org-vault-credential-queries";
import {
  buildDepartureQueries,
  buildMachineKeyDepartureQueries,
  discoverDepartureRecipients,
  droppedMachineKeyIds,
} from "./org-vault-departure";
import { revokedMachineKeyIds, runGuardedBatch, VAULT_CHANGED_MESSAGE } from "./org-vault-guard";
import { findRecipientOwner, listRecipientOwners } from "./org-vault-recipient-owners";
import { toVaultModel, VAULT_COLUMNS } from "./org-vault-row";

import type { OrgVaultKeyWraps } from "../db/schema";
import type {
  CredentialDekRefModel,
  CredentialRef,
  EncryptedCredentialType,
  EnvVaultRecipientKind,
  OrgVaultKeyWrapModel,
  OrgVaultModel,
} from "../vault-models";
import type { VaultRecipientOwner } from "./org-vault-recipient-owners";

export interface OrgVaultRepository {
  /** The org's vault row (version + timestamps), or `null` if not yet bootstrapped. */
  readonly getVault: (params: {
    readonly organizationId: string;
  }) => Effect.Effect<OrgVaultModel | null>;

  /**
   * Atomically create the vault (version 1) "born forked": the credentials-vault
   * recipient wraps AND the env-vault recipient wraps, stamping `env_vault_cutover_at`
   * so the env vault is active from genesis (no separate cutover step). A genesis org
   * has no env DEKs to re-key, so this is a plain INSERT (the org-row PK is the
   * atomicity guard) — not the CAS/re-key path used by a post-hoc cutover.
   */
  readonly bootstrap: (params: {
    readonly organizationId: string;
    readonly wraps: readonly {
      readonly userEncryptionKeyId: string;
      readonly wrappedKey: string;
    }[];
    readonly envWraps: readonly {
      readonly recipientKind: EnvVaultRecipientKind;
      readonly recipientId: string;
      readonly wrappedKey: string;
    }[];
    readonly now: string;
  }) => Effect.Effect<OrgVaultModel, Conflict>;

  /** A single recipient's wrap at a given version, or `null` if not granted. */
  readonly findWrap: (params: {
    readonly organizationId: string;
    readonly vaultVersion: number;
    readonly userEncryptionKeyId: string;
  }) => Effect.Effect<OrgVaultKeyWrapModel | null>;

  /**
   * Insert one wrap row, but only if `vaultVersion` still equals the current
   * version (compare-and-swap) and the recipient may still hold one: its key is not
   * revoked, and a person's key belongs to a member. Otherwise it fails `Conflict`
   * so the caller re-reads and retries; a duplicate recipient at the version also
   * fails `Conflict`.
   */
  readonly addWrap: (params: {
    readonly organizationId: string;
    readonly vaultVersion: number;
    readonly userEncryptionKeyId: string;
    readonly wrappedKey: string;
    readonly now: string;
  }) => Effect.Effect<OrgVaultKeyWrapModel, Conflict>;

  /** All recipient wraps at a given version (for the Access view + rotation planning). */
  readonly listWraps: (params: {
    readonly organizationId: string;
    readonly vaultVersion: number;
  }) => Effect.Effect<readonly OrgVaultKeyWrapModel[]>;

  /**
   * Every credentials-vault row in the org (type + id) — the rotation coverage
   * set. `includeEnv` adds env-var revisions, which belong to the credentials
   * vault only until the org cuts over to a separate env vault (spec 11).
   */
  readonly listCredentialRefs: (params: {
    readonly organizationId: string;
    readonly includeEnv: boolean;
  }) => Effect.Effect<readonly CredentialRef[]>;

  /** Every wrapped DEK in the credentials vault — the source set the client re-wraps in a rotation. */
  readonly listCredentialDeks: (params: {
    readonly organizationId: string;
    readonly includeEnv: boolean;
  }) => Effect.Effect<readonly CredentialDekRefModel[]>;

  /**
   * Atomically rotate the vault key: re-wrap the new key to every surviving
   * recipient, drop the old wraps, re-wrap every credential's DEK, and bump the
   * version `fromVersion → fromVersion + 1` — all guarded by compare-and-swap on
   * `fromVersion`. A lost CAS (a concurrent rotation moved the version) mutates
   * nothing and fails `Conflict`, and so does a credential left at `fromVersion`
   * (uploaded since the caller checked coverage against {@link listCredentialRefs}),
   * a recipient that lost its wrap in the meantime, or an env value in
   * `credentialDeks` after a cutover moved those to the env vault.
   */
  readonly rotate: (params: {
    readonly organizationId: string;
    readonly fromVersion: number;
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
  }) => Effect.Effect<OrgVaultModel, Conflict>;

  /**
   * Bind a member's departure to the vault: drop every wrap in THIS org for the
   * device keys owned by `userId` (the org-scoped revoke), flip the vault to
   * `rotation_pending`, and globally revoke a device key only if it no longer
   * holds a wrap in ANY org — device keys are user-global (shared across orgs),
   * so one still wrapped elsewhere stays live. After the env-vault cutover the
   * user's env wraps go too, those of their account key included. Returns the id of
   * every dropped recipient, device and account, for audit; a no-op returning `[]`
   * if the user has no wrap here (or no vault).
   */
  readonly dropDeviceWrapsForUser: (params: {
    readonly organizationId: string;
    readonly userId: string;
    readonly reason: string;
    readonly now: string;
  }) => Effect.Effect<readonly string[]>;

  /**
   * Drop every wrap still held by a revoked machine key of the org and flag each
   * vault that had one. Returns the ids of those keys. Revoking a robot drops its
   * wraps itself; this catches one granted at the same moment.
   */
  readonly dropRevokedMachineWraps: (params: {
    readonly organizationId: string;
    readonly reason: string;
    readonly now: string;
  }) => Effect.Effect<readonly string[]>;

  /** One person with the roles that decide whether they may be a recipient, or `null`. */
  readonly findRecipientOwner: (params: {
    readonly organizationId: string;
    readonly userId: string;
  }) => Effect.Effect<VaultRecipientOwner | null>;

  /**
   * The people behind the device and account recipients of both vaults, each once,
   * with the roles that decide whether they may still be one.
   */
  readonly listRecipientOwners: (params: {
    readonly organizationId: string;
  }) => Effect.Effect<readonly VaultRecipientOwner[]>;
}

export class OrgVaultRepo extends Context.Service<OrgVaultRepo, OrgVaultRepository>()(
  "api/OrgVaultRepo",
) {}

// -- D1 Adapter -------------------------------------------------------------

const WRAP_COLUMNS = [
  "organization_id",
  "vault_version",
  "user_encryption_key_id",
  "wrapped_key",
  "created_at",
] as const;

const toWrapModel = (row: Selectable<OrgVaultKeyWraps>): OrgVaultKeyWrapModel => ({
  organizationId: row.organization_id,
  vaultVersion: row.vault_version,
  userEncryptionKeyId: row.user_encryption_key_id,
  wrappedKey: row.wrapped_key,
  createdAt: row.created_at,
});

export const OrgVaultRepoLive = Layer.succeed(OrgVaultRepo, {
  getVault: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("org_vaults")
          .select(VAULT_COLUMNS)
          .where("organization_id", "=", params.organizationId)
          .executeTakeFirst(),
      );
      return row === undefined ? null : toVaultModel(row, params.organizationId);
    }),

  bootstrap: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const session = yield* d1Session;
      const queries: Compilable[] = [
        db.insertInto("org_vaults").values({
          organization_id: params.organizationId,
          vault_version: 1,
          // Born forked: stamp the env-vault cutover at genesis so the env vault is
          // the default and `env-vault migrate` is never needed.
          env_vault_version: 1,
          env_vault_cutover_at: params.now,
          created_at: params.now,
          updated_at: params.now,
        }),
        ...params.wraps.map((wrap) =>
          db.insertInto("org_vault_key_wraps").values({
            organization_id: params.organizationId,
            vault_version: 1,
            user_encryption_key_id: wrap.userEncryptionKeyId,
            wrapped_key: wrap.wrappedKey,
            created_at: params.now,
          }),
        ),
        ...params.envWraps.map((wrap) =>
          db.insertInto("org_env_vault_key_wraps").values({
            organization_id: params.organizationId,
            env_vault_version: 1,
            recipient_kind: wrap.recipientKind,
            recipient_id: wrap.recipientId,
            wrapped_key: wrap.wrappedKey,
            created_at: params.now,
          }),
        ),
      ];
      yield* d1WithUniqueCheck(
        async () => session.batch(bindForBatch(session, queries)),
        "Vault already initialized for this organization",
      );
      return {
        organizationId: params.organizationId,
        vaultVersion: 1,
        createdAt: params.now,
        updatedAt: params.now,
        rotationPending: false,
        rotationPendingSince: null,
        rotationPendingReason: null,
        envVaultVersion: 1,
        envRotationPending: false,
        envRotationPendingSince: null,
        envRotationPendingReason: null,
        envVaultCutoverAt: params.now,
      };
    }),

  findWrap: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("org_vault_key_wraps")
          .select(WRAP_COLUMNS)
          .where("organization_id", "=", params.organizationId)
          .where("vault_version", "=", params.vaultVersion)
          .where("user_encryption_key_id", "=", params.userEncryptionKeyId)
          .executeTakeFirst(),
      );
      return row === undefined ? null : toWrapModel(row);
    }),

  addWrap: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const session = yield* d1Session;
      const insertQuery = insertWrapGuarded(db, {
        organizationId: params.organizationId,
        insertVersion: params.vaultVersion,
        guardVersion: params.vaultVersion,
        userEncryptionKeyId: params.userEncryptionKeyId,
        wrappedKey: params.wrappedKey,
        now: params.now,
        liveOnly: true,
      });
      // The WHERE clause (version, recipient) and the INSERT are one atomic statement.
      const result = yield* d1WithUniqueCheck(async () => {
        const compiled = insertQuery.compile();
        return session
          .prepare(compiled.sql)
          .bind(...compiled.parameters)
          .run();
      }, "Recipient already holds a vault key wrap at this version");
      if (result.meta.changes === 0) {
        return yield* new Conflict({
          message:
            "Vault version changed, or the recipient lost access, since read; re-fetch and retry",
        });
      }
      return {
        organizationId: params.organizationId,
        vaultVersion: params.vaultVersion,
        userEncryptionKeyId: params.userEncryptionKeyId,
        wrappedKey: params.wrappedKey,
        createdAt: params.now,
      };
    }),

  listWraps: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("org_vault_key_wraps")
          .select(WRAP_COLUMNS)
          .where("organization_id", "=", params.organizationId)
          .where("vault_version", "=", params.vaultVersion)
          .orderBy("created_at", "asc")
          .execute(),
      );
      return rows.map(toWrapModel);
    }),

  listCredentialRefs: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const [credentialRows, auxRows] = yield* d1Batch(
        credentialRefQueries(db, params.organizationId, params.includeEnv),
      );
      return [...credentialRows, ...auxRows].map((row) => ({
        credentialType: row.credential_type,
        id: row.id,
      }));
    }),

  listCredentialDeks: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const [credentialRows, auxRows] = yield* d1Batch(
        credentialDekQueries(db, params.organizationId, params.includeEnv),
      );
      return [...credentialRows, ...auxRows].map((row) => ({
        credentialType: row.credential_type,
        credentialId: row.id,
        wrappedDek: row.wrapped_dek,
        vaultVersion: row.vault_version,
      }));
    }),

  rotate: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const newVersion = params.fromVersion + 1;

      const results = yield* runGuardedBatch(buildRotateQueries(db, { ...params, newVersion }), {
        abortMessage: VAULT_CHANGED_MESSAGE,
        duplicateMessage: "Recipient appears twice in the rotation wraps",
      });

      // 0 changes on the version bump = concurrent rotation; CAS guard fired.
      const cas = results.at(-1);
      if ((cas?.meta.changes ?? 0) === 0) {
        return yield* new Conflict({
          message: "Vault version changed since read; re-fetch and retry",
        });
      }

      // Re-read the full row so the returned model carries the untouched EV state
      // (a CV rotation never alters env_vault_*); the row now reflects newVersion.
      const vaultRow = yield* Effect.promise(async () =>
        db
          .selectFrom("org_vaults")
          .select(VAULT_COLUMNS)
          .where("organization_id", "=", params.organizationId)
          .executeTakeFirst(),
      );
      return vaultRow === undefined
        ? {
            organizationId: params.organizationId,
            vaultVersion: newVersion,
            createdAt: params.now,
            updatedAt: params.now,
            rotationPending: false,
            rotationPendingSince: null,
            rotationPendingReason: null,
            envVaultVersion: 1,
            envRotationPending: false,
            envRotationPendingSince: null,
            envRotationPendingReason: null,
            envVaultCutoverAt: null,
          }
        : toVaultModel(vaultRow, params.organizationId);
    }),

  dropDeviceWrapsForUser: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const session = yield* d1Session;
      const { cvKeyIds, evDeviceKeyIds, accountKeyIds } = yield* Effect.promise(async () =>
        discoverDepartureRecipients(db, {
          organizationId: params.organizationId,
          userId: params.userId,
        }),
      );
      if (cvKeyIds.length === 0 && evDeviceKeyIds.length === 0 && accountKeyIds.length === 0) {
        return [];
      }
      const allDeviceKeyIds = [...new Set([...cvKeyIds, ...evDeviceKeyIds])];
      const queries = buildDepartureQueries(db, {
        organizationId: params.organizationId,
        now: params.now,
        reason: params.reason,
        cvKeyIds,
        evDeviceKeyIds,
        accountKeyIds,
        allDeviceKeyIds,
      });
      yield* Effect.promise(async () => session.batch(bindForBatch(session, queries)));
      return [...allDeviceKeyIds, ...accountKeyIds];
    }),

  dropRevokedMachineWraps: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { 2: credentialWraps, 3: envWraps } = yield* d1Batch(
        buildMachineKeyDepartureQueries(db, {
          ...params,
          robotKeyIds: revokedMachineKeyIds(db, params.organizationId),
        }),
      );
      return droppedMachineKeyIds(credentialWraps, envWraps);
    }),

  findRecipientOwner: (params) =>
    kyselyDb.pipe(
      Effect.flatMap((db) => Effect.promise(async () => findRecipientOwner(db, params))),
      Effect.map(toDbNull),
    ),

  listRecipientOwners: (params) =>
    kyselyDb.pipe(
      Effect.flatMap((db) =>
        Effect.promise(async () => listRecipientOwners(db, params.organizationId)),
      ),
    ),
});
