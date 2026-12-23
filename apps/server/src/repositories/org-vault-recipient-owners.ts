import type { Kysely, QueryCreator } from "kysely";

import type { DB } from "../db/schema";
import type { ProjectRole } from "../models";

/** Someone whose device or account key holds a vault wrap, with their live roles. */
export interface VaultRecipientOwner {
  readonly userId: string;
  /** `null` once they are no longer a member of the org. */
  readonly memberRole: string | null;
  /** The platform-wide role (superadmin). */
  readonly userRole: string | null;
  /** Every distinct role they hold on a project, explicit or org-wide. */
  readonly projectRoles: readonly ProjectRole[];
}

const isRole = (role: ProjectRole | null): role is ProjectRole => role !== null;

type WithOwners = QueryCreator<DB & { owners: { user_id: string | null } }>;

/** Each person in the `owners` table expression, once, with their roles in the org. */
const withRoles = async (
  db: WithOwners,
  organizationId: string,
): Promise<readonly VaultRecipientOwner[]> => {
  const rows = await db
    .selectFrom("owners as o")
    .innerJoin("user as u", "u.id", "o.user_id")
    .leftJoin("member as m", (join) =>
      join.onRef("m.user_id", "=", "u.id").on("m.organization_id", "=", organizationId),
    )
    .leftJoin("project_member as pm", (join) =>
      join
        .onRef("pm.principal_id", "=", "m.id")
        .on("pm.principal_type", "=", "member")
        .on("pm.organization_id", "=", organizationId),
    )
    // An org-wide role is a role on each existing project, so none without projects.
    .leftJoin("org_project_member as opm", (join) =>
      join
        .onRef("opm.principal_id", "=", "m.id")
        .on("opm.principal_type", "=", "member")
        .on("opm.organization_id", "=", organizationId)
        .on((eb) =>
          eb.exists(
            eb
              .selectFrom("projects as p")
              .select(eb.lit(1).as("one"))
              .where("p.organization_id", "=", organizationId),
          ),
        ),
    )
    .select([
      "u.id as user_id",
      "u.role as user_role",
      "m.role as member_role",
      "pm.role as project_role",
      "opm.role as all_projects_role",
    ])
    .distinct()
    .execute();

  return [...Map.groupBy(rows, (row) => row.user_id)].flatMap(([userId, held]) =>
    held.slice(0, 1).map((row) => ({
      userId,
      memberRole: row.member_role,
      userRole: row.user_role,
      projectRoles: [
        ...new Set(held.flatMap((role) => [role.project_role, role.all_projects_role])),
      ].filter(isRole),
    })),
  );
};

/**
 * Owners of the user-scoped recipients at each vault's current version. One query
 * whatever the size of the org: this runs inside every request that can strip
 * someone of access. Org-owned recovery and machine keys have no owner to check.
 */
export const listRecipientOwners = async (
  db: Kysely<DB>,
  organizationId: string,
): Promise<readonly VaultRecipientOwner[]> =>
  withRoles(
    db.with("owners", (cte) =>
      cte
        .selectFrom("org_vaults as v")
        .innerJoin("org_vault_key_wraps as w", (join) =>
          join
            .onRef("w.organization_id", "=", "v.organization_id")
            .onRef("w.vault_version", "=", "v.vault_version"),
        )
        .innerJoin("user_encryption_keys as k", "k.id", "w.user_encryption_key_id")
        .select("k.user_id")
        .where("v.organization_id", "=", organizationId)
        .where("k.kind", "=", "device")
        .union(
          cte
            .selectFrom("org_vaults as v")
            .innerJoin("org_env_vault_key_wraps as w", (join) =>
              join
                .onRef("w.organization_id", "=", "v.organization_id")
                .onRef("w.env_vault_version", "=", "v.env_vault_version"),
            )
            .innerJoin("user_encryption_keys as k", "k.id", "w.recipient_id")
            .select("k.user_id")
            .where("v.organization_id", "=", organizationId)
            .where("v.env_vault_cutover_at", "is not", null)
            .where("w.recipient_kind", "=", "device"),
        )
        .union(
          // A member with web-only env access holds an account wrap and nothing else.
          cte
            .selectFrom("org_vaults as v")
            .innerJoin("org_env_vault_key_wraps as w", (join) =>
              join
                .onRef("w.organization_id", "=", "v.organization_id")
                .onRef("w.env_vault_version", "=", "v.env_vault_version"),
            )
            .innerJoin("account_keys as a", "a.id", "w.recipient_id")
            .select("a.user_id")
            .where("v.organization_id", "=", organizationId)
            .where("v.env_vault_cutover_at", "is not", null)
            .where("w.recipient_kind", "=", "account"),
        ),
    ),
    organizationId,
  );

/** The same for one person, whether or not they hold a wrap. */
export const findRecipientOwner = async (
  db: Kysely<DB>,
  params: { readonly organizationId: string; readonly userId: string },
): Promise<VaultRecipientOwner | undefined> => {
  const [owner] = await withRoles(
    db.with("owners", (cte) =>
      cte.selectFrom("user").select("id as user_id").where("id", "=", params.userId),
    ),
    params.organizationId,
  );
  return owner;
};
