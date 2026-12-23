// Organization-lifecycle side effects wired into Better Auth's
// `organizationHooks` (auth.ts). These run inside plugin routes (org create,
// invitation accept/reject) — outside the Effect HttpApi layers — so
// they speak raw D1, mirroring auth/memberships.ts.

// New orgs are born with `production` protected
// (docs/specs/authz/GITLAB-RBAC-SPEC.md §3a; existing orgs were seeded by
// migration 0081).
export const seedProtectedEnvironments = async (
  db: D1Database,
  organizationId: string,
): Promise<void> => {
  await db
    .prepare(
      `INSERT INTO "protected_environment" ("organization_id", "environment")
       VALUES (?, 'production')
       ON CONFLICT ("organization_id", "environment") DO NOTHING`,
    )
    .bind(organizationId)
    .run();
};

// Runs between Better Auth's insert of the organization and its insert of the
// owner, so an organization that has an owner always has production protected. On
// a failure the bare organization goes again: it would hold its slug, and the
// owner's next try would be told that the organization exists.
export const prepareNewOrganization = async (
  db: D1Database,
  organizationId: string,
): Promise<void> => {
  // eslint-disable-next-line functional/no-try-statements -- the organization row must not outlive the failure
  try {
    await seedProtectedEnvironments(db, organizationId);
  } catch (error) {
    await db
      .prepare(
        `DELETE FROM "organization"
         WHERE "id" = ?1 AND NOT EXISTS (SELECT 1 FROM "member" WHERE "organization_id" = ?1)`,
      )
      .bind(organizationId)
      .run();
    // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook stops the create by throwing
    throw error;
  }
};

const roleRank = (column: string) =>
  `CASE ${column} WHEN 'maintainer' THEN 3 WHEN 'developer' THEN 2 ELSE 1 END`;

// Apply the project grants an invitation carries (GITLAB-RBAC-SPEC §4c): each
// grant was validated against the INVITER when the invitation was created, so
// accept just materializes them — per-project grants as project_member rows,
// the org-wide ("all projects") grant as an org_project_member row — on the
// new member and consumes the grant rows. One D1 batch keeps apply+sweep
// atomic. A grant never lowers a role the member already holds, and nothing is
// stored once the member has been removed again. The invitation ends as accepted:
// Better Auth has set that already, unless this finishes an accept that failed.
export const applyInvitationGrants = async (
  db: D1Database,
  params: {
    readonly invitationId: string;
    readonly organizationId: string;
    readonly memberId: string;
    readonly actorEmail: string;
  },
): Promise<void> => {
  const grants = await db
    .prepare(
      `SELECT "project_id", "role" FROM "invitation_project_grant"
       WHERE "invitation_id" = ? AND "organization_id" = ?`,
    )
    .bind(params.invitationId, params.organizationId)
    .all<{ project_id: string; role: string }>();
  const orgGrant = await db
    .prepare(
      `SELECT "role" FROM "invitation_org_project_grant"
       WHERE "invitation_id" = ? AND "organization_id" = ?`,
    )
    .bind(params.invitationId, params.organizationId)
    .first<{ role: string }>();
  const rows = grants.results;
  const sweeps = [
    db
      .prepare(`DELETE FROM "invitation_project_grant" WHERE "invitation_id" = ?`)
      .bind(params.invitationId),
    db
      .prepare(`DELETE FROM "invitation_org_project_grant" WHERE "invitation_id" = ?`)
      .bind(params.invitationId),
    db
      .prepare(
        `UPDATE "invitation" SET "status" = 'accepted' WHERE "id" = ? AND "status" = 'pending'`,
      )
      .bind(params.invitationId),
  ];
  if (rows.length === 0 && orgGrant === null) {
    await db.batch(sweeps);
    return;
  }
  const now = new Date().toISOString();
  await db.batch([
    ...rows.map((row) =>
      db
        .prepare(
          `INSERT INTO "project_member"
             ("id", "organization_id", "project_id", "principal_type", "principal_id", "role", "created_at")
           SELECT ?, "organization_id", ?, 'member', "id", ?, ?
           FROM "member" WHERE "id" = ? AND "organization_id" = ?
           ON CONFLICT ("project_id", "principal_type", "principal_id")
           DO UPDATE SET "role" = excluded."role", "updated_at" = excluded."created_at"
           WHERE ${roleRank('excluded."role"')} > ${roleRank('"project_member"."role"')}`,
        )
        .bind(
          crypto.randomUUID(),
          row.project_id,
          row.role,
          now,
          params.memberId,
          params.organizationId,
        ),
    ),
    ...(orgGrant === null
      ? []
      : [
          db
            .prepare(
              `INSERT INTO "org_project_member"
                 ("id", "organization_id", "principal_type", "principal_id", "role", "created_at")
               SELECT ?, "organization_id", 'member', "id", ?, ?
               FROM "member" WHERE "id" = ? AND "organization_id" = ?
               ON CONFLICT ("organization_id", "principal_type", "principal_id")
               DO UPDATE SET "role" = excluded."role", "updated_at" = excluded."created_at"
               WHERE ${roleRank('excluded."role"')} > ${roleRank('"org_project_member"."role"')}`,
            )
            .bind(crypto.randomUUID(), orgGrant.role, now, params.memberId, params.organizationId),
        ]),
    db
      .prepare(
        `INSERT INTO "audit_logs"
           ("id", "organization_id", "actor_id", "actor_email", "action", "resource_type", "resource_id", "metadata", "source")
         SELECT ?, "organization_id", NULL, ?, 'member.grants_applied', 'member', "id", ?, 'session'
         FROM "member" WHERE "id" = ? AND "organization_id" = ?`,
      )
      .bind(
        crypto.randomUUID(),
        params.actorEmail,
        JSON.stringify({
          invitationId: params.invitationId,
          projects: rows.map((row) => ({ projectId: row.project_id, role: row.role })),
          ...(orgGrant === null ? {} : { allProjectsRole: orgGrant.role }),
        }),
        params.memberId,
        params.organizationId,
      ),
    ...sweeps,
  ]);
};

// Better Auth has already closed the invitation when it calls the after-hook, and
// a closed one cannot be accepted again. So a failure opens it again: the next
// accept finds a member and gives them the grants.
export const applyAcceptedInvitation = async (
  db: D1Database,
  params: Parameters<typeof applyInvitationGrants>[1],
): Promise<void> => {
  // eslint-disable-next-line functional/no-try-statements -- the invitation must be open again after the failure
  try {
    await applyInvitationGrants(db, params);
  } catch (error) {
    await db
      .prepare(
        `UPDATE "invitation" SET "status" = 'pending' WHERE "id" = ? AND "status" = 'accepted'`,
      )
      .bind(params.invitationId)
      .run();
    // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook fails the request by throwing
    throw error;
  }
};

// Grants die with their invitation — swept on reject so a re-used
// invitation id can never resurrect stale access.
export const sweepInvitationGrants = async (
  db: D1Database,
  invitationId: string,
): Promise<void> => {
  await db.batch([
    db
      .prepare(`DELETE FROM "invitation_project_grant" WHERE "invitation_id" = ?`)
      .bind(invitationId),
    db
      .prepare(`DELETE FROM "invitation_org_project_grant" WHERE "invitation_id" = ?`)
      .bind(invitationId),
  ]);
};
