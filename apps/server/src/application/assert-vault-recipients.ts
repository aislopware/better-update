import { Effect } from "effect";

import { BadRequest, Conflict, NotFound } from "../errors";
import { MemberRepo } from "../repositories/member-repo";
import { UserEncryptionKeyRepo } from "../repositories/user-encryption-keys";
import { RECIPIENT_OWNER_NOT_MEMBER_MESSAGE } from "./assert-vault-recipient-in-org";

import type { VaultRecipientKey } from "../repositories/user-encryption-keys";
import type { EnvVaultRecipientKind } from "../vault-models";

/** A recipient as submitted. Only env-vault wraps claim a kind; it must be the stored one. */
export interface SubmittedRecipient {
  readonly recipientKind?: EnvVaultRecipientKind;
  readonly recipientId: string;
}

/** A recovery/machine key is org-owned; one registered under another org is invalid here. */
export const isForeignOrgKey = (
  key: { readonly organizationId: string | null },
  organizationId: string,
): boolean => key.organizationId !== null && key.organizationId !== organizationId;

/**
 * Pair each submitted recipient with its stored key, or with `undefined` when
 * there is none. A key of another organization counts as none, so that its id is
 * answered like one that does not exist.
 */
const resolveRecipients = (organizationId: string, recipients: readonly SubmittedRecipient[]) =>
  Effect.gen(function* () {
    const keyRepo = yield* UserEncryptionKeyRepo;
    const keys = yield* keyRepo.findVaultRecipients({
      ids: [...new Set(recipients.map(({ recipientId }) => recipientId))],
    });
    const byId = new Map(keys.map((key) => [key.id, key]));
    return recipients.map((recipient) => {
      const key = byId.get(recipient.recipientId);
      const isUsable =
        key !== undefined &&
        !isForeignOrgKey(key, organizationId) &&
        (recipient.recipientKind === undefined || recipient.recipientKind === key.kind);
      return { recipient, key: isUsable ? key : undefined };
    });
  });

/** The stored key of one recipient, or `NotFound`, also when it is of another kind. */
export const resolveRecipient = (organizationId: string, recipient: SubmittedRecipient) =>
  Effect.gen(function* () {
    const [resolved] = yield* resolveRecipients(organizationId, [recipient]);
    if (resolved?.key === undefined) {
      return yield* new NotFound({ message: "Encryption key not found" });
    }
    return resolved.key;
  });

const isLiveRecoveryKey = (key: VaultRecipientKey | undefined): boolean =>
  key?.kind === "recovery" && !key.revoked;

/**
 * The full recipient set of a vault that has no earlier one (bootstrap, env-vault
 * cutover): each key exists, is live, and belongs to this org or to one of its
 * members. The rules of a single grant, checked for the whole set in two queries.
 * Returns the stored keys.
 */
export const assertRecipientsEligible = (params: {
  readonly organizationId: string;
  readonly recipients: readonly SubmittedRecipient[];
}) =>
  Effect.gen(function* () {
    const memberRepo = yield* MemberRepo;
    const resolved = yield* resolveRecipients(params.organizationId, params.recipients);
    const members = yield* memberRepo.listByOrg({ organizationId: params.organizationId });
    const memberIds = new Set(members.map((member) => member.userId));
    yield* Effect.forEach(
      resolved,
      ({ recipient: { recipientId }, key }) =>
        Effect.gen(function* () {
          if (key === undefined) {
            return yield* new NotFound({ message: `Encryption key not found: ${recipientId}` });
          }
          if (key.revoked) {
            return yield* new BadRequest({
              message: `Cannot wrap the vault to a revoked key: ${recipientId}`,
            });
          }
          if (key.ownerUserId !== null && !memberIds.has(key.ownerUserId)) {
            return yield* new BadRequest({
              message: `${RECIPIENT_OWNER_NOT_MEMBER_MESSAGE}: ${recipientId}`,
            });
          }
          return undefined;
        }),
      { discard: true },
    );
    return resolved.flatMap(({ key }) => (key === undefined ? [] : [key]));
  });

/** Credentials-vault wraps carry no kind, env-vault wraps always do. */
const identityOf = ({ recipientKind, recipientId }: SubmittedRecipient): string =>
  recipientKind === undefined ? recipientId : `${recipientKind}:${recipientId}`;

/**
 * A rotation may only keep recipients: each one holds a wrap at the version being
 * rotated, or is a live recovery key of the org, which is how a lost one gets
 * replaced. A removed or downgraded member has lost their wrap, so a rotation
 * planned before that cannot bring them back. At least one live recovery key must
 * remain. The rotation batch repeats the first rule atomically; this names the key.
 */
export const assertRotationRecipients = (params: {
  readonly organizationId: string;
  readonly recipients: readonly SubmittedRecipient[];
  readonly holders: readonly SubmittedRecipient[];
}) =>
  Effect.gen(function* () {
    const holderIds = new Set(params.holders.map(identityOf));
    const resolved = yield* resolveRecipients(params.organizationId, params.recipients);

    yield* Effect.forEach(
      resolved,
      ({ recipient, key }) =>
        Effect.gen(function* () {
          // A wrap held by another org's key is not kept, or it would outlive every rotation.
          const isKept = key !== undefined && holderIds.has(identityOf(recipient));
          if (!isKept && !isLiveRecoveryKey(key)) {
            return yield* new Conflict({
              message: `Recipient ${recipient.recipientId} does not hold the current vault key; its access may have been removed. List the recipients again and retry`,
            });
          }
          return undefined;
        }),
      { discard: true },
    );

    if (!resolved.some(({ key }) => isLiveRecoveryKey(key))) {
      return yield* new BadRequest({ message: "Rotation must keep an offline recovery recipient" });
    }
    return undefined;
  });
