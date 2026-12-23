import { compact } from "@better-update/type-guards";
import { Context, Effect, Layer } from "effect";

import type { Selectable } from "kysely";

import { ROBOT_BEARER_PREFIX } from "../auth/constants";
import { d1Batch, kyselyDb } from "../cloudflare/db";
import { CryptoService } from "../domain/crypto-service";
import { NotFound } from "../errors";
import { auditDeleteQuery } from "./audit-logs";
import { onMissingParent } from "./d1-helpers";
import { buildMachineKeyDepartureQueries, droppedMachineKeyIds } from "./org-vault-departure";

import type { RobotAccount } from "../db/schema";
import type { ProjectRole } from "../models";
import type { AuditLogEntry } from "./audit-logs";

// -- Port -------------------------------------------------------------------

// A PROJECT-scoped robot account (GITLAB-RBAC-SPEC §1b, v2): the single CI
// identity that both authenticates HTTP calls (bearer half) and, once linked,
// decrypts the credential vault (the `userEncryptionKeyId` half — a
// `user_encryption_keys` row of kind 'machine'). One robot = one project +
// one project role + one bearer, all NOT NULL invariants since migration 0094
// (legacy pre-v2 rows are gone). The hashed bearer secret is never read out
// of the repository.
export interface RobotAccountModel {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly bearerStart: string;
  readonly userEncryptionKeyId: string | null;
  readonly projectId: string;
  readonly role: ProjectRole;
  readonly createdAt: string;
}

export interface CreateRobotAccountInput {
  readonly organizationId: string;
  readonly name: string;
  readonly projectId: string;
  readonly role: ProjectRole;
  /** The robot's age public key, registered as a `machine`-kind vault recipient. */
  readonly publicKey: string;
  readonly fingerprint: string;
}

export interface CreateRobotAccountResult {
  /** The plaintext bearer secret — returned ONCE, never persisted in cleartext. */
  readonly bearerSecret: string;
  readonly model: RobotAccountModel;
}

export interface RobotAccountRepository {
  /**
   * Mint an org-scoped robot account: the `machine`-kind `user_encryption_keys`
   * row (vault recipient) and the `robot_account` row are inserted in ONE atomic
   * `D1.batch`, so a failure can never leave an orphaned vault recipient. The
   * bearer secret is hashed exactly like the deleted apikey feature did
   * (SHA-256 -> unpadded base64url).
   */
  readonly create: (
    params: CreateRobotAccountInput,
  ) => Effect.Effect<CreateRobotAccountResult, NotFound>;

  /**
   * All robot accounts for an org, newest first, optionally scoped to one
   * project. Never selects the hashed bearer.
   */
  readonly list: (params: {
    readonly organizationId: string;
    readonly projectId?: string | undefined;
  }) => Effect.Effect<readonly RobotAccountModel[]>;

  readonly findById: (params: {
    readonly id: string;
    readonly organizationId: string;
  }) => Effect.Effect<RobotAccountModel, NotFound>;

  /**
   * Rename and/or change the project role in place. The project itself is a
   * mint-time invariant and never changes here. A rename also relabels the
   * linked machine-kind vault recipient (its label was born as the robot's
   * name) in the same atomic batch, so vault access listings stay in sync.
   * An empty patch is a no-op returning the current row.
   */
  readonly update: (params: {
    readonly id: string;
    readonly organizationId: string;
    readonly name?: string | undefined;
    readonly role?: ProjectRole | undefined;
  }) => Effect.Effect<RobotAccountModel, NotFound>;

  /**
   * Re-mint the bearer secret only — the linked vault identity (if any) is left
   * untouched. Used to rotate a compromised bearer.
   */
  readonly rotateBearer: (params: {
    readonly id: string;
    readonly organizationId: string;
  }) => Effect.Effect<{ readonly bearerSecret: string }, NotFound>;

  /**
   * Delete a robot account, scoped to its org, together with its vault access:
   * one atomic batch drops its machine key's wraps in both vaults, flags each
   * vault that held one for rotation, revokes the key, stores `audit` and deletes
   * the row. The bearer stops authenticating immediately.
   */
  readonly revoke: (params: {
    readonly id: string;
    readonly organizationId: string;
    readonly audit: AuditLogEntry;
  }) => Effect.Effect<{
    /** `false` when no robot matched. */
    readonly deleted: boolean;
    /** Machine keys that lost a vault wrap — non-empty means a rotation is pending. */
    readonly droppedMachineKeyIds: readonly string[];
  }>;

  /** Bearer verification for auth middleware — SHA-256 hash lookup. */
  readonly verifyBearer: (params: { readonly plaintext: string }) => Effect.Effect<{
    readonly id: string;
    readonly organizationId: string;
    readonly name: string;
    readonly projectId: string;
    readonly role: ProjectRole;
  } | null>;
}

export class RobotAccountRepo extends Context.Service<RobotAccountRepo, RobotAccountRepository>()(
  "api/RobotAccountRepo",
) {}

// -- D1 Adapter -------------------------------------------------------------

// Same body length / charset / rejection-sampling scheme the deleted apikey
// feature used — kept identical since there's no reason to weaken it, not
// because anything still verifies against the old plugin.
const KEY_BODY_LENGTH = 64;
// Four characters past the fixed prefix, so the stored start tells robots apart.
const START_LENGTH = ROBOT_BEARER_PREFIX.length + 4;
const ALPHABET_SIZE = 62;

// Map an index in [0, 61] to a charcode arithmetically (no array lookup, so no
// `noUncheckedIndexedAccess` undefined): 0-25 → a-z, 26-51 → A-Z, 52-61 → 0-9.
const indexToChar = (index: number): string => {
  if (index < 26) {
    return String.fromCodePoint(97 + index);
  }
  if (index < 52) {
    return String.fromCodePoint(65 + (index - 26));
  }
  return String.fromCodePoint(48 + (index - 52));
};

// Reject-sample bytes ≥ 248 so each kept byte maps uniformly onto the 62-char
// alphabet (248 = 62 * 4); this avoids modulo bias. ~3% rejection rate.
const REJECT_THRESHOLD = 248;

// Over-sample by 2× so rejection sampling almost surely yields `length`
// survivors in one draw; recurse to top up the (astronomically rare) shortfall.
const randomKeyBody = (length: number): string => {
  const body = [...crypto.getRandomValues(new Uint8Array(length * 2))]
    .filter((byte) => byte < REJECT_THRESHOLD)
    .slice(0, length)
    .map((byte) => indexToChar(byte % ALPHABET_SIZE))
    .join("");
  return body.length === length ? body : body + randomKeyBody(length - body.length);
};

const PUBLIC_COLUMNS = [
  "id",
  "organization_id",
  "name",
  "bearer_start",
  "user_encryption_key_id",
  "project_id",
  "project_role",
  "created_at",
] as const;

type RobotAccountRow = Pick<Selectable<RobotAccount>, (typeof PUBLIC_COLUMNS)[number]>;

const toModel = (row: RobotAccountRow): RobotAccountModel => ({
  id: row.id,
  organizationId: row.organization_id,
  name: row.name,
  bearerStart: row.bearer_start,
  userEncryptionKeyId: row.user_encryption_key_id,
  projectId: row.project_id,
  role: row.project_role,
  createdAt: row.created_at,
});

// Shared by `findById` and `update` (an empty patch degrades to a read).
const findById = (params: { readonly id: string; readonly organizationId: string }) =>
  Effect.gen(function* () {
    const db = yield* kyselyDb;
    const row = yield* Effect.promise(async () =>
      db
        .selectFrom("robot_account")
        .select(PUBLIC_COLUMNS)
        .where("id", "=", params.id)
        .where("organization_id", "=", params.organizationId)
        .where("revoked_at", "is", null)
        .executeTakeFirst(),
    );
    if (row === undefined) {
      return yield* new NotFound({ message: "Robot account not found" });
    }
    return toModel(row);
  });

export const RobotAccountRepoLive = Layer.effect(
  RobotAccountRepo,
  Effect.gen(function* () {
    const cryptoService = yield* CryptoService;

    const mintBearer = Effect.gen(function* () {
      const plaintext = `${ROBOT_BEARER_PREFIX}${randomKeyBody(KEY_BODY_LENGTH)}`;
      // Digest failure is unrecoverable here, so surface it as a defect (orDie)
      // — the repo's success channel carries no expected error.
      const hash = yield* cryptoService.sha256Base64Url(plaintext).pipe(Effect.orDie);
      return { plaintext, hash, start: plaintext.slice(0, START_LENGTH) };
    });

    return {
      create: (params) =>
        Effect.gen(function* () {
          const db = yield* kyselyDb;
          const bearer = yield* mintBearer;
          const id = crypto.randomUUID();
          const userEncryptionKeyId = crypto.randomUUID();
          const now = new Date().toISOString();

          // One atomic batch: the vault-recipient row and the robot row land (or
          // roll back) together — a failure can't leave an orphaned machine key.
          yield* d1Batch([
            db.insertInto("user_encryption_keys").values({
              id: userEncryptionKeyId,
              user_id: null,
              organization_id: params.organizationId,
              kind: "machine",
              public_key: params.publicKey,
              label: params.name,
              fingerprint: params.fingerprint,
              created_at: now,
              last_used_at: null,
              revoked_at: null,
            }),
            db.insertInto("robot_account").values({
              id,
              organization_id: params.organizationId,
              name: params.name,
              bearer_key_hash: bearer.hash,
              bearer_start: bearer.start,
              user_encryption_key_id: userEncryptionKeyId,
              project_id: params.projectId,
              project_role: params.role,
              created_at: now,
              revoked_at: null,
            }),
          ]).pipe(onMissingParent(new NotFound({ message: "Project not found" })));

          return {
            bearerSecret: bearer.plaintext,
            model: {
              id,
              organizationId: params.organizationId,
              name: params.name,
              bearerStart: bearer.start,
              userEncryptionKeyId,
              projectId: params.projectId,
              role: params.role,
              createdAt: now,
            },
          };
        }),

      list: (params) =>
        Effect.gen(function* () {
          const db = yield* kyselyDb;
          const { projectId } = params;
          const rows = yield* Effect.promise(async () => {
            const base = db
              .selectFrom("robot_account")
              .select(PUBLIC_COLUMNS)
              .where("organization_id", "=", params.organizationId)
              .where("revoked_at", "is", null);
            const scoped =
              projectId === undefined ? base : base.where("project_id", "=", projectId);
            return scoped.orderBy("created_at", "desc").execute();
          });
          return rows.map(toModel);
        }),

      findById,

      update: (params) =>
        Effect.gen(function* () {
          const db = yield* kyselyDb;
          const { name } = params;
          const patch = compact({ name, project_role: params.role });
          if (Object.keys(patch).length === 0) {
            return yield* findById(params);
          }
          // Resolve the row first (NotFound short-circuit + the linked key id
          // a rename must relabel).
          const current = yield* findById(params);
          const robotUpdate = db
            .updateTable("robot_account")
            .set(patch)
            .where("id", "=", params.id)
            .where("organization_id", "=", params.organizationId)
            .where("revoked_at", "is", null)
            .returning(PUBLIC_COLUMNS);
          if (name === undefined || current.userEncryptionKeyId === null) {
            const row = yield* Effect.promise(async () => robotUpdate.executeTakeFirst());
            if (row === undefined) {
              return yield* new NotFound({ message: "Robot account not found" });
            }
            return toModel(row);
          }
          // A rename also relabels the linked machine recipient (its label was
          // born as the robot's name) — one atomic batch, so the vault access
          // listing can never show a stale name.
          const [rows] = yield* d1Batch([
            robotUpdate,
            db
              .updateTable("user_encryption_keys")
              .set({ label: name })
              .where("id", "=", current.userEncryptionKeyId),
          ]);
          const [row] = rows;
          if (row === undefined) {
            return yield* new NotFound({ message: "Robot account not found" });
          }
          return toModel(row);
        }),

      rotateBearer: (params) =>
        Effect.gen(function* () {
          const db = yield* kyselyDb;
          const bearer = yield* mintBearer;
          const row = yield* Effect.promise(async () =>
            db
              .updateTable("robot_account")
              .set({ bearer_key_hash: bearer.hash, bearer_start: bearer.start })
              .where("id", "=", params.id)
              .where("organization_id", "=", params.organizationId)
              .where("revoked_at", "is", null)
              .returning(PUBLIC_COLUMNS)
              .executeTakeFirst(),
          );
          if (row === undefined) {
            return yield* new NotFound({ message: "Robot account not found" });
          }
          return { bearerSecret: bearer.plaintext };
        }),

      revoke: (params) =>
        Effect.gen(function* () {
          const db = yield* kyselyDb;
          const {
            2: credentialWraps,
            3: envWraps,
            6: robots,
          } = yield* d1Batch([
            ...buildMachineKeyDepartureQueries(db, {
              organizationId: params.organizationId,
              now: new Date().toISOString(),
              reason: `robot-revoke:${params.id}`,
              robotKeyIds: db
                .selectFrom("robot_account")
                .select("user_encryption_key_id")
                .where("id", "=", params.id)
                .where("organization_id", "=", params.organizationId),
            }),
            auditDeleteQuery(
              db,
              params.audit,
              db
                .selectFrom("robot_account")
                .select("id")
                .where("id", "=", params.id)
                .where("organization_id", "=", params.organizationId),
            ),
            db
              .deleteFrom("robot_account")
              .where("id", "=", params.id)
              .where("organization_id", "=", params.organizationId)
              .returning("id"),
          ]);
          return {
            deleted: robots.length > 0,
            droppedMachineKeyIds: droppedMachineKeyIds(credentialWraps, envWraps),
          };
        }),

      verifyBearer: (params) =>
        Effect.gen(function* () {
          const db = yield* kyselyDb;
          const hash = yield* cryptoService.sha256Base64Url(params.plaintext).pipe(Effect.orDie);
          const row = yield* Effect.promise(async () =>
            db
              .selectFrom("robot_account")
              .select(["id", "organization_id", "name", "project_id", "project_role"])
              .where("bearer_key_hash", "=", hash)
              .where("revoked_at", "is", null)
              .executeTakeFirst(),
          );
          if (row === undefined) {
            return null;
          }
          return {
            id: row.id,
            organizationId: row.organization_id,
            name: row.name,
            projectId: row.project_id,
            role: row.project_role,
          };
        }),
    } satisfies RobotAccountRepository;
  }),
);
