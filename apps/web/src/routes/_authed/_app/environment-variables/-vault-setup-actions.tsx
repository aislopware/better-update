import { getApiError, getTypedApiError } from "@better-update/api-client";
import {
  accountKeysQueryOptions,
  envVaultWrapsQueryOptions,
} from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import { Link } from "@better-update/ui/components/link";
import { ArrowClockwiseIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";

import { fireAndForget } from "../../../../lib/data-table";
import { meQueryOptions } from "../../../../queries/org";
import { EnrollAccountKeyDialog } from "../account/-account-key-dialogs";
import { EnvVaultUnlockDialog } from "./-env-vault-unlock-dialog";

import type { UnlockedEnvVault } from "../../../../lib/env-vault/use-env-vault";

/**
 * The locked-state entry point on the vault origin. Walks a new user through the
 * three things needed to unlock the env vault, branching on no-step-up reads:
 *   1. no account key  → "Set up vault access" (self-enroll, picks own passphrase)
 *   2. account key, not yet an env recipient → wait for an admin to grant access
 *   3. account key + env wrap → the unlock dialog (passkey step-up + passphrase)
 * Rendered only when `vault.enabled` (host-gated upstream) and still locked.
 */
export const VaultSetupActions = ({
  orgId,
  onUnlocked,
}: {
  orgId: string;
  onUnlocked: (vault: UnlockedEnvVault) => void;
}) => {
  const meQuery = useQuery(meQueryOptions(orgId));
  const accountKeysQuery = useQuery(accountKeysQueryOptions(orgId));
  const wrapsQuery = useQuery(envVaultWrapsQueryOptions(orgId));

  // Enrolling is offered only to someone known to have no key. A request that
  // failed says nothing about it, so it gets a retry instead. A refusal is an
  // answer that asking again does not change, so it gets the server's reason.
  if (!meQuery.data || !accountKeysQuery.data) {
    const failed = [meQuery, accountKeysQuery].filter((query) => query.isLoadingError);
    const refused = failed.find((query) => getTypedApiError(query.error)?._tag === "Forbidden");
    if (refused) {
      return <p className="text-kumo-subtle text-sm">{getApiError(refused.error)}</p>;
    }
    return failed.length > 0 ? (
      <Button
        variant="secondary"
        icon={<ArrowClockwiseIcon weight="bold" />}
        onClick={() => {
          fireAndForget(Promise.all(failed.map(async (query) => query.refetch())));
        }}
      >
        Could not check vault access — try again
      </Button>
    ) : (
      <Button variant="secondary" loading>
        Checking access…
      </Button>
    );
  }

  const userId = meQuery.data.user?.id;
  const myAccountKey = accountKeysQuery.data.items.find((key) => key.userId === userId);

  if (myAccountKey === undefined) {
    // The dialog invalidates `accountKeysQueryKey` on success, which refetches this
    // query and advances the machine — no explicit callback needed.
    return <EnrollAccountKeyDialog orgId={orgId} />;
  }

  // The account key exists; it can only unlock once an admin wraps the env-vault
  // key to it. While that wrap is absent, surface a clear waiting state (the
  // browser cannot self-grant — it holds no vault key).
  const hasEnvWrap = wrapsQuery.data?.recipients.some(
    (recipient) =>
      recipient.recipientKind === "account" && recipient.recipientId === myAccountKey.id,
  );
  if (hasEnvWrap === false) {
    return (
      <p className="text-kumo-subtle text-sm">
        Account key enrolled — waiting for an admin to grant env-vault access.{" "}
        <Link href="/account/passkeys">Add a passkey</Link> while you wait.
      </p>
    );
  }

  return <EnvVaultUnlockDialog orgId={orgId} onUnlocked={onUnlocked} />;
};
