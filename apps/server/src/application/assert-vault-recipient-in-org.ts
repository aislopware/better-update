import { Effect } from "effect";

import { BadRequest } from "../errors";
import { OrgVaultRepo } from "../repositories/org-vault";
import { hasVaultAccess } from "./reconcile-vault-recipients";

export const RECIPIENT_OWNER_NOT_MEMBER_MESSAGE =
  "Recipient key's owner is not a member of this organization";

// A user-owned recipient key (device or account kind) carries no
// `organization_id` column — it is bound to a USER, reachable via the member
// roster. So before granting a vault to such a key, verify its owner is a
// current member of the acting org; otherwise a `vaultAccess:create` holder
// could wrap the org's vault to an out-of-org user's key (given its id +
// public key), leaking decryption access. Recovery/machine keys carry an
// organization_id and are checked directly by the caller, so they never reach
// here.
//
// A member below developer on every project could not use the wrap, and the
// reconcile after the grant would drop it again and flag the whole vault for
// rotation, so that grant is refused too.
export const assertVaultRecipientOwnerInOrg = (params: {
  readonly ownerUserId: string | null;
  readonly organizationId: string;
}) =>
  Effect.gen(function* () {
    const vaults = yield* OrgVaultRepo;
    const owner =
      params.ownerUserId === null
        ? null
        : yield* vaults.findRecipientOwner({
            organizationId: params.organizationId,
            userId: params.ownerUserId,
          });
    if (!owner?.memberRole) {
      return yield* new BadRequest({
        message: RECIPIENT_OWNER_NOT_MEMBER_MESSAGE,
      });
    }
    if (!hasVaultAccess(owner)) {
      return yield* new BadRequest({
        message:
          "Recipient key's owner has no vault access: give them the Developer role on a project first",
      });
    }
    return undefined;
  });
