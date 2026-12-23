import { toDbNull } from "@better-update/type-guards";
import { Context, Effect, Layer } from "effect";

import { d1Batch, kyselyDb } from "../cloudflare/db";
import { auditDeleteQuery } from "./audit-logs";

import type { AuditLogEntry } from "./audit-logs";

// -- MemberRepo: membership-meta reads --------------------------------------

/** A member's identity within an org, as needed by the remove-member guard. */
export interface MemberRow {
  readonly id: string;
  /** Membership role — `owner | member` in the unified IAM model. */
  readonly role: string;
  /** The underlying user id — needed to drop the departing member's vault wraps. */
  readonly userId: string;
}

export interface MemberRepository {
  /**
   * The organization id a `member.id` belongs to, or `null` when no such member
   * exists. Used by the policy-attachment handler to confirm a principal is a
   * member of the acting org before attaching a policy.
   */
  readonly findOrgId: (params: { readonly memberId: string }) => Effect.Effect<string | null>;

  /**
   * Look up a member by id, scoped to its org so no caller can inspect another
   * org's membership. Returns `null` when the id is absent in this org.
   */
  readonly findInOrg: (params: {
    readonly id: string;
    readonly organizationId: string;
  }) => Effect.Effect<MemberRow | null>;

  /**
   * Take the owner role from a member, in one statement that needs another owner
   * in the org: of two owners who go at the same moment, only one can. Returns
   * `false`, and changes nothing, for the last owner.
   */
  readonly releaseOwner: (params: {
    readonly id: string;
    readonly organizationId: string;
  }) => Effect.Effect<boolean>;

  /**
   * Delete a member and their project roles, explicit and org-wide, and store
   * `audit`, in one batch. Scoped to its org so no caller can remove another org's
   * member. Returns `false` when the id is absent in this org.
   */
  readonly remove: (params: {
    readonly id: string;
    readonly organizationId: string;
    readonly audit: AuditLogEntry;
  }) => Effect.Effect<boolean>;

  /** Set a member's org role (admin ⇄ member; owners are guarded by the handler). */
  readonly updateRole: (params: {
    readonly id: string;
    readonly organizationId: string;
    readonly role: "admin" | "member";
  }) => Effect.Effect<void>;

  /** Every member of an org (id + role + userId) — feeds the access-summaries endpoint. */
  readonly listByOrg: (params: {
    readonly organizationId: string;
  }) => Effect.Effect<readonly MemberRow[]>;
}

export class MemberRepo extends Context.Service<MemberRepo, MemberRepository>()("api/MemberRepo") {}

export const MemberRepoLive = Layer.succeed(MemberRepo, {
  findOrgId: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("member")
          .select("organization_id")
          .where("id", "=", params.memberId)
          .executeTakeFirst(),
      );
      return toDbNull(row?.organization_id);
    }),

  findInOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("member")
          .select(["id", "role", "user_id"])
          .where("id", "=", params.id)
          .where("organization_id", "=", params.organizationId)
          .executeTakeFirst(),
      );
      return row ? { id: row.id, role: row.role, userId: row.user_id } : null;
    }),

  releaseOwner: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const result = yield* Effect.promise(async () =>
        db
          .updateTable("member")
          .set({ role: "admin" })
          .where("id", "=", params.id)
          .where("organization_id", "=", params.organizationId)
          .where("role", "=", "owner")
          .where((eb) =>
            eb.exists(
              eb
                .selectFrom("member as other")
                .select(eb.lit(1).as("one"))
                .where("other.organization_id", "=", params.organizationId)
                .where("other.role", "=", "owner")
                .where("other.id", "<>", params.id),
            ),
          )
          .executeTakeFirst(),
      );
      return Number(result.numUpdatedRows) > 0;
    }),

  remove: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { 1: removed } = yield* d1Batch([
        auditDeleteQuery(
          db,
          params.audit,
          db
            .selectFrom("member")
            .select("id")
            .where("id", "=", params.id)
            .where("organization_id", "=", params.organizationId),
        ),
        db
          .deleteFrom("member")
          .where("id", "=", params.id)
          .where("organization_id", "=", params.organizationId)
          .returning("id"),
        db
          .deleteFrom("project_member")
          .where("organization_id", "=", params.organizationId)
          .where("principal_type", "=", "member")
          .where("principal_id", "=", params.id),
        db
          .deleteFrom("org_project_member")
          .where("organization_id", "=", params.organizationId)
          .where("principal_type", "=", "member")
          .where("principal_id", "=", params.id),
      ]);
      return removed.length > 0;
    }),

  updateRole: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db
          .updateTable("member")
          .set({ role: params.role })
          .where("id", "=", params.id)
          .where("organization_id", "=", params.organizationId)
          .execute(),
      );
    }),

  listByOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("member")
          .select(["id", "role", "user_id"])
          .where("organization_id", "=", params.organizationId)
          .execute(),
      );
      return rows.map((row) => ({ id: row.id, role: row.role, userId: row.user_id }));
    }),
});
