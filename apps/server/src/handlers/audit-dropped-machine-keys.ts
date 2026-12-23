import { Effect } from "effect";

import { logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";

/**
 * Audit the vault access that deleted robots lost, under their project when it is
 * known. No-op when none of them held a wrap: nothing was dropped and no vault
 * waits for a rotation.
 */
export const auditDroppedMachineKeys = (params: {
  readonly projectId?: string;
  readonly reason: string;
  readonly droppedMachineKeyIds: readonly string[];
}) =>
  Effect.gen(function* () {
    if (params.droppedMachineKeyIds.length === 0) {
      return;
    }
    const ctx = yield* CurrentActor;
    yield* logAudit({
      action: "vault.recipient.dropped",
      resourceType: "vaultAccess",
      resourceId: ctx.organizationId,
      projectId: params.projectId,
      metadata: {
        reason: params.reason,
        droppedMachineKeyIds: params.droppedMachineKeyIds,
        rotationPending: true,
      },
    });
  });
