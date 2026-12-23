import { Effect } from "effect";

import { reconcileVaultRecipients } from "../application/reconcile-vault-recipients";
import { logAudit } from "../audit/logger";
import { orLogFailure } from "../middleware/logging";
import { OrgVaultRepo } from "../repositories/org-vault";
import { auditDroppedMachineKeys } from "./audit-dropped-machine-keys";

/**
 * Run the vault-recipient reconcile after an IAM mutation that can strip access or
 * a grant that such a mutation can overtake, and audit any drops. It also drops the
 * wraps of revoked machine keys. NEVER fails the caller: the mutation already
 * succeeded, so a reconcile failure must not turn it into an error. That covers
 * defects too, which is what a D1 error is. The log line is then the only trace
 * that someone may have kept their wrap; the next reconcile picks it up. See
 * vault-lifecycle-revocation §3.6.
 */
export const reconcileVaultAccess = (params: {
  readonly organizationId: string;
  readonly reason: string;
}) =>
  Effect.gen(function* () {
    const droppedUserIds = yield* reconcileVaultRecipients(params);
    if (droppedUserIds.length > 0) {
      yield* logAudit({
        action: "vault.recipient.dropped",
        resourceType: "vaultAccess",
        resourceId: params.organizationId,
        metadata: { reason: params.reason, droppedUserIds, rotationPending: true },
      });
    }
    const vaults = yield* OrgVaultRepo;
    const droppedMachineKeyIds = yield* vaults.dropRevokedMachineWraps({
      ...params,
      now: new Date().toISOString(),
    });
    yield* auditDroppedMachineKeys({ reason: params.reason, droppedMachineKeyIds });
  }).pipe(orLogFailure("Vault recipient reconcile failed", { ...params }));
