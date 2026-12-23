import { Effect } from "effect";

import { toOrgRole } from "../auth/middleware";
import { roleIsOwner } from "../auth/owner";
import { isVaultParticipant } from "../auth/role-matrix";
import { roleIsSuperadmin } from "../auth/superadmin";
import { orLogFailure } from "../middleware/logging";
import { OrgVaultRepo } from "../repositories/org-vault";

import type { VaultRecipientOwner } from "../repositories/org-vault-recipient-owners";

// Mirror the request-time gate (auth/policy.ts assertVaultParticipant): owner +
// superadmin bypass; otherwise vault participation = ≥ developer on some
// project (org admins qualify via their implicit maintainer-everywhere rank).
// Resolved off-request from the persisted member + project_member rows, so it
// reflects the live state after the IAM mutation that triggered the reconcile.
export const hasVaultAccess = (owner: VaultRecipientOwner): boolean => {
  // No longer a member of the org → no vault access.
  if (owner.memberRole === null) {
    return false;
  }
  if (roleIsOwner(owner.memberRole) || roleIsSuperadmin(owner.userRole)) {
    return true;
  }
  return isVaultParticipant({
    orgRole: toOrgRole(owner.memberRole),
    // The rule asks for the best role on any project, so the keys do not matter.
    projectRoles: Object.fromEntries(owner.projectRoles.entries()),
  });
};

/**
 * One authoritative pass binding the IAM access lifecycle to the vault recipient
 * set. For every device or account key wrapped at a live vault version, if its
 * owner is no longer a vault participant (removed from the org, or left without
 * ≥ developer on any project), drop their wraps, flag the vault for rotation, and
 * revoke the device key on its last org — via the same `dropDeviceWrapsForUser`
 * the removal path uses.
 *
 * Fire it after ANY IAM change that can strip access (policy detach, group
 * membership/policy change, policy edit/delete) instead of diffing each site:
 * a whole-org reconcile converges even when one edit strips access from many
 * members at once. Org-owned recovery/machine recipients are never touched. One
 * person whose drop fails is logged and does not keep the others from theirs.
 * Returns the dropped user ids. See docs/specs/build/10-vault-lifecycle-revocation.md §3.6.
 */
export const reconcileVaultRecipients = (params: {
  readonly organizationId: string;
  readonly reason: string;
}) =>
  Effect.gen(function* () {
    const orgVault = yield* OrgVaultRepo;
    const owners = yield* orgVault.listRecipientOwners({ organizationId: params.organizationId });
    const now = new Date().toISOString();
    const outcomes = yield* Effect.forEach(
      owners.filter((owner) => !hasVaultAccess(owner)),
      ({ userId }) =>
        orgVault
          .dropDeviceWrapsForUser({
            organizationId: params.organizationId,
            userId,
            reason: params.reason,
            now,
          })
          .pipe(
            Effect.map((dropped) => (dropped.length > 0 ? userId : null)),
            orLogFailure("Vault recipient reconcile failed", { ...params, userId }),
          ),
      // Sequential: each drop mutates the same vault row + rotation-pending flag.
      { concurrency: 1 },
    );
    return outcomes.filter((userId): userId is string => typeof userId === "string");
  });
