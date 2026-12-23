import { Context, Effect, Layer } from "effect";
import { chunk } from "es-toolkit";
import { sql } from "kysely";

import type { Kysely, Selectable } from "kysely";

import { d1Batch, kyselyDb } from "../cloudflare/db";
import { Conflict } from "../errors";
import { onConstraintFailure } from "./d1-helpers";

import type { DB, Invitation } from "../db/schema";
import type { ProjectRole } from "../models";

// -- Port -------------------------------------------------------------------

// An organization invitation row, as surfaced by the IAM-gated
// create/list/cancel endpoints. Mirrors the `invitation` table columns the
// better-auth `organization` plugin's accept-invitation handler reads (status /
// expires_at / role / email). Lives here (not models.ts) since the repo +
// handler are its only consumers.
export interface InvitationModel {
  readonly id: string;
  readonly email: string;
  // The `invitation.role` column is nullable; the IAM-gated create path always
  // writes a non-null role ("member" by default), but list may surface legacy
  // better-auth-created rows, so the model carries the column's true nullability.
  readonly role: string | null;
  readonly status: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

/**
 * A project grant carried by a pending invitation (GITLAB-RBAC-SPEC §4c). The
 * better-auth accept hook (auth/org-lifecycle.ts) turns it into a
 * `project_member` row.
 */
export interface InvitationProjectGrantModel {
  readonly projectId: string;
  readonly role: ProjectRole;
}

export interface CreateInvitationInput {
  readonly organizationId: string;
  readonly email: string;
  readonly role: string;
  /** A real `user.id` — the column FK-references `user(id)`. */
  readonly inviterUserId: string;
  /** At most one per project. */
  readonly grants: readonly InvitationProjectGrantModel[];
  /** The org-wide ("all projects") grant, an `org_project_member` row on accept. */
  readonly allProjectsRole: ProjectRole | null;
}

/** A pending invitation that a newer one to the same address cancelled. */
export interface ReplacedInvitation {
  readonly id: string;
  readonly role: string | null;
}

export interface InvitationRepository {
  /**
   * INSERT a pending invitation row compatible with better-auth's
   * accept-invitation handler: `status = "pending"`, a future `expires_at`
   * (48h, matching the plugin's `invitationExpiresIn` default), the recipient
   * `email`, the org id, the role, and the inviter's `user.id`. Dates are stored
   * as ISO 8601 strings — the format better-auth's sqlite adapter writes
   * (`supportsDates: false` → `Date.toISOString()`) and reads back via
   * `new Date(value)`, so `accept-invitation`'s `expiresAt`/`status` checks see
   * an identical shape.
   *
   * In the same batch the row gets its grants, and any pending invitation of the
   * org to that address is cancelled and loses its own: one link is live, and a
   * failure leaves everything as it was. Conflict, and no change, when a member
   * has that address.
   */
  readonly create: (params: CreateInvitationInput) => Effect.Effect<
    {
      readonly invitation: InvitationModel;
      readonly replaced: readonly ReplacedInvitation[];
    },
    Conflict
  >;

  /** All invitations for an org, newest first (all statuses). */
  readonly list: (params: {
    readonly organizationId: string;
  }) => Effect.Effect<readonly InvitationModel[]>;

  /**
   * Cancel a pending invitation by id, scoped to its org so no caller can touch
   * another org's invite. Sets `status = "canceled"` (rather than deleting) so a
   * canceled invite fails better-auth's `status !== "pending"` accept guard while
   * the row stays visible in the list. The grants it carries are deleted with it.
   * Returns `false` when the id is absent in this org or was not pending.
   */
  readonly cancel: (params: {
    readonly id: string;
    readonly organizationId: string;
  }) => Effect.Effect<boolean>;
}

export class InvitationRepo extends Context.Service<InvitationRepo, InvitationRepository>()(
  "api/InvitationRepo",
) {}

// -- D1 Adapter -------------------------------------------------------------

// 48h, matching the better-auth `organization` plugin's `invitationExpiresIn`
// default (3600 * 48 seconds). Stored as an absolute ISO 8601 expiry.
const INVITATION_TTL_MS = 48 * 60 * 60 * 1000;

// Status set on cancel. better-auth's accept-invitation rejects anything whose
// status is not exactly "pending", so this verbatim string blocks acceptance.
const CANCELED_STATUS = "canceled";
const PENDING_STATUS = "pending";

// D1 takes 100 bound parameters per statement, and a grant row binds five.
const GRANTS_PER_INSERT = 20;

const COLUMNS = ["id", "email", "role", "status", "expires_at", "created_at"] as const;

type InvitationRow = Pick<Selectable<Invitation>, (typeof COLUMNS)[number]>;

const toModel = (row: InvitationRow): InvitationModel => ({
  id: row.id,
  email: row.email,
  role: row.role,
  status: row.status,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
});

/**
 * Cancel the org's pending invitations with this id or to this address. The
 * grants go first, while the rows they belong to can still be told apart as
 * pending: those of an invitation that was just accepted are not touched. The
 * last query returns the invitations it cancelled.
 */
const cancelPendingQueries = (
  db: Kysely<DB>,
  organizationId: string,
  match: { readonly column: "id" | "email"; readonly value: string },
) => {
  const pendingIds = db
    .selectFrom("invitation")
    .select("id")
    .where("organization_id", "=", organizationId)
    .where(match.column, "=", match.value)
    .where("status", "=", PENDING_STATUS);
  return [
    db.deleteFrom("invitation_project_grant").where("invitation_id", "in", pendingIds),
    db.deleteFrom("invitation_org_project_grant").where("invitation_id", "in", pendingIds),
    db
      .updateTable("invitation")
      .set({ status: CANCELED_STATUS })
      .where("id", "in", pendingIds)
      .returning(["id", "role"]),
  ] as const;
};

/** The member of the org with this lowercase address, in whatever case they signed up. */
const memberWithEmail = (db: Kysely<DB>, email: string, organizationId: string) =>
  db
    .selectFrom("member as m")
    .innerJoin("user as u", "u.id", "m.user_id")
    .select("m.id")
    .where("m.organization_id", "=", organizationId)
    .where((eb) => eb(eb.fn("lower", ["u.email"]), "=", email));

export const InvitationRepoLive = Layer.succeed(InvitationRepo, {
  create: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const now = new Date();
      const createdAt = now.toISOString();
      const invitation: InvitationModel = {
        id: crypto.randomUUID(),
        // Normalize to match better-auth's invite write path (it stores
        // email.toLowerCase()); accept compares emails case-insensitively, so
        // both write paths now persist identically-cased rows.
        email: params.email.toLowerCase(),
        role: params.role,
        status: PENDING_STATUS,
        expiresAt: new Date(now.getTime() + INVITATION_TTL_MS).toISOString(),
        createdAt,
      };

      const { 2: replaced } = yield* d1Batch([
        ...cancelPendingQueries(db, params.organizationId, {
          column: "email",
          value: invitation.email,
        }),
        db.insertInto("invitation").values({
          id: invitation.id,
          // NULL fails the whole batch: the address can become a member's, by an
          // older invitation, until the moment this one is stored.
          organization_id: sql<string>`CASE WHEN EXISTS ${memberWithEmail(db, invitation.email, params.organizationId)} THEN NULL ELSE ${params.organizationId} END`,
          email: invitation.email,
          role: invitation.role,
          status: invitation.status,
          expires_at: invitation.expiresAt,
          created_at: createdAt,
          inviter_id: params.inviterUserId,
        }),
        ...chunk([...params.grants], GRANTS_PER_INSERT).map((grants) =>
          db.insertInto("invitation_project_grant").values(
            grants.map((grant) => ({
              invitation_id: invitation.id,
              organization_id: params.organizationId,
              project_id: grant.projectId,
              role: grant.role,
              created_at: createdAt,
            })),
          ),
        ),
        ...(params.allProjectsRole === null
          ? []
          : [
              db.insertInto("invitation_org_project_grant").values({
                invitation_id: invitation.id,
                organization_id: params.organizationId,
                role: params.allProjectsRole,
                created_at: createdAt,
              }),
            ]),
      ]).pipe(
        onConstraintFailure(
          "NOT NULL constraint failed: invitation.organization_id",
          new Conflict({
            message: `${params.email} is already a member of this organization. Change their role or project access on the Members page instead.`,
          }),
        ),
      );

      return { invitation, replaced };
    }),

  list: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("invitation")
          .select(COLUMNS)
          .where("organization_id", "=", params.organizationId)
          .orderBy("created_at", "desc")
          .execute(),
      );
      return rows.map(toModel);
    }),

  cancel: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { 2: canceled } = yield* d1Batch(
        cancelPendingQueries(db, params.organizationId, { column: "id", value: params.id }),
      );
      return canceled.length > 0;
    }),
});
