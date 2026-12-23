import { Context, Effect, Layer } from "effect";
import { sql } from "kysely";

import type { Selectable } from "kysely";

import { kyselyDb } from "../cloudflare/db";
import { NotFound } from "../errors";
import { d1RunWithUniqueCheck } from "./d1-helpers";

import type { UserEncryptionKeys } from "../db/schema";
import type { Conflict } from "../errors";
import type { EncryptionKeyKind } from "../models";
import type { EnvVaultRecipientKind, UserEncryptionKeyModel } from "../vault-models";

// -- Port -------------------------------------------------------------------

/** What decides whether a key may receive a vault key, whichever table it is in. */
export interface VaultRecipientKey {
  readonly id: string;
  readonly kind: EnvVaultRecipientKind;
  /** The person behind a device or account key; `null` for an org-owned key. */
  readonly ownerUserId: string | null;
  /** The org a recovery or machine key belongs to; `null` for a personal key. */
  readonly organizationId: string | null;
  readonly revoked: boolean;
}

export interface UserEncryptionKeyRepository {
  readonly insert: (params: {
    readonly id: string;
    readonly userId: string | null;
    readonly organizationId: string | null;
    readonly kind: EncryptionKeyKind;
    readonly publicKey: string;
    readonly label: string;
    readonly fingerprint: string;
    readonly createdAt: string;
  }) => Effect.Effect<void, Conflict>;

  readonly findById: (params: {
    readonly id: string;
  }) => Effect.Effect<UserEncryptionKeyModel, NotFound>;

  /**
   * The stored facts about vault recipients, in one query. The ids may name device,
   * recovery and machine keys or account keys; an unknown id has no entry.
   */
  readonly findVaultRecipients: (params: {
    readonly ids: readonly string[];
  }) => Effect.Effect<readonly VaultRecipientKey[]>;

  /** Keys visible to the actor in this org: org-owned (machine/recovery) plus the caller's own devices. */
  readonly listForActor: (params: {
    readonly organizationId: string;
    readonly userId: string | null;
  }) => Effect.Effect<readonly UserEncryptionKeyModel[]>;

  /**
   * Recipients an admin can grant the vault to: org-owned keys plus the device
   * key of every current org member, so a freshly-registered member device is
   * discoverable for `credentials access grant`.
   */
  readonly listGrantable: (params: {
    readonly organizationId: string;
  }) => Effect.Effect<readonly UserEncryptionKeyModel[]>;

  /** Stamp the moment this key downloaded a wrap to unlock a vault (telemetry only). */
  readonly touchLastUsed: (params: {
    readonly id: string;
    readonly now: string;
  }) => Effect.Effect<void>;
}

export class UserEncryptionKeyRepo extends Context.Service<
  UserEncryptionKeyRepo,
  UserEncryptionKeyRepository
>()("api/UserEncryptionKeyRepo") {}

// -- D1 Adapter -------------------------------------------------------------

const COLUMNS = [
  "id",
  "user_id",
  "organization_id",
  "kind",
  "public_key",
  "label",
  "fingerprint",
  "created_at",
  "last_used_at",
  "revoked_at",
] as const;

const toModel = (row: Selectable<UserEncryptionKeys>): UserEncryptionKeyModel => ({
  id: row.id,
  userId: row.user_id,
  organizationId: row.organization_id,
  kind: row.kind,
  publicKey: row.public_key,
  label: row.label,
  fingerprint: row.fingerprint,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  revokedAt: row.revoked_at,
});

export const UserEncryptionKeyRepoLive = Layer.succeed(UserEncryptionKeyRepo, {
  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* d1RunWithUniqueCheck(
        async () =>
          db
            .insertInto("user_encryption_keys")
            .values({
              id: params.id,
              user_id: params.userId,
              organization_id: params.organizationId,
              kind: params.kind,
              public_key: params.publicKey,
              label: params.label,
              fingerprint: params.fingerprint,
              created_at: params.createdAt,
              last_used_at: null,
              revoked_at: null,
            })
            .execute(),
        "Encryption key already registered",
      );
    }),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("user_encryption_keys")
          .select(COLUMNS)
          .where("id", "=", params.id)
          .executeTakeFirst(),
      );
      if (row === undefined) {
        return yield* new NotFound({ message: "Encryption key not found" });
      }
      return toModel(row);
    }),

  findVaultRecipients: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      // One JSON parameter: a recipient set can outgrow D1's limit of 100.
      const ids = sql<string>`(SELECT "value" FROM json_each(${JSON.stringify(params.ids)}))`;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("user_encryption_keys")
          .select((eb) => [
            "id",
            eb.ref("kind").$castTo<EnvVaultRecipientKind>().as("kind"),
            "user_id",
            "organization_id",
            "revoked_at",
          ])
          .where("id", "in", ids)
          .unionAll(
            db
              .selectFrom("account_keys")
              .select((eb) => [
                "id",
                sql.lit<EnvVaultRecipientKind>("account").as("kind"),
                eb.ref("user_id").$castTo<string | null>().as("user_id"),
                sql<string | null>`NULL`.as("organization_id"),
                "revoked_at",
              ])
              .where("id", "in", ids),
          )
          .execute(),
      );
      return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        ownerUserId: row.user_id,
        organizationId: row.organization_id,
        revoked: row.revoked_at !== null,
      }));
    }),

  listForActor: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("user_encryption_keys")
          .select(COLUMNS)
          .where((eb) => {
            const orgCondition = eb("organization_id", "=", params.organizationId);
            return params.userId === null
              ? orgCondition
              : eb.or([orgCondition, eb("user_id", "=", params.userId)]);
          })
          .orderBy("created_at", "desc")
          .execute(),
      );
      return rows.map(toModel);
    }),

  listGrantable: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      // Org-owned keys (machine/recovery) plus every device key whose owner is a
      // current member of the org. Device keys carry no organization_id, so they
      // are reached via the member roster rather than a direct column match.
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("user_encryption_keys")
          .select(COLUMNS)
          .where((eb) =>
            eb.or([
              eb("organization_id", "=", params.organizationId),
              eb(
                "user_id",
                "in",
                eb
                  .selectFrom("member")
                  .select("user_id")
                  .where("organization_id", "=", params.organizationId),
              ),
            ]),
          )
          .orderBy("created_at", "desc")
          .execute(),
      );
      return rows.map(toModel);
    }),

  touchLastUsed: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db
          .updateTable("user_encryption_keys")
          .set({ last_used_at: params.now })
          .where("id", "=", params.id)
          .execute(),
      );
    }),
});
