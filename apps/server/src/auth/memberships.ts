import { roleIsSuperadmin } from "./superadmin";

export const findFirstMembershipOrgId = async (
  db: D1Database,
  userId: string,
): Promise<string | null> => {
  const row = await db
    .prepare(
      "SELECT organization_id FROM member WHERE user_id = ? ORDER BY created_at ASC, id ASC LIMIT 1",
    )
    .bind(userId)
    .first<{ organization_id: string }>();
  if (row === null) {
    return null;
  }
  return row.organization_id;
};

/** What a signed-in user may do, as far as D1 knows it right now. */
export interface SessionAccess {
  readonly approved: boolean;
  readonly isSuperadmin: boolean;
  readonly userRole: string | null;
  /** The user's membership of the given organization, if any. */
  readonly member: { readonly id: string; readonly role: string } | null;
}

/**
 * Read the account state and the membership of one organization in one query.
 * From the primary (`env.DB`, not a D1 session), and not from the login session:
 * that holds a copy of the user from when it was made, and a revoked approval or
 * membership must take effect on the next request.
 */
export const readSessionAccess = async (
  db: D1Database,
  params: { readonly userId: string; readonly organizationId: string | null },
): Promise<SessionAccess> => {
  const row = await db
    .prepare(
      `SELECT u."approved", u."role" AS "userRole", m."id" AS "memberId", m."role" AS "memberRole"
       FROM "user" u
       LEFT JOIN "member" m ON m."user_id" = u."id" AND m."organization_id" = ?
       WHERE u."id" = ?`,
    )
    .bind(params.organizationId, params.userId)
    .first<{
      approved: number | null;
      userRole: string | null;
      memberId: string | null;
      memberRole: string | null;
    }>();
  if (row === null) {
    return { approved: false, isSuperadmin: false, userRole: null, member: null };
  }
  return {
    approved: row.approved === 1,
    isSuperadmin: roleIsSuperadmin(row.userRole),
    userRole: row.userRole,
    member:
      row.memberId === null || row.memberRole === null
        ? null
        : { id: row.memberId, role: row.memberRole },
  };
};
