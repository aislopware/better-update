import { Effect } from "effect";

import { IdentityError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { getActiveOrgId } from "./credential-cipher";
import {
  grantEnvRecipientIdempotent,
  orgHasCutOver,
  unlockEnvVaultKeyInteractive,
} from "./env-vault-access";
import { activeRecipient } from "./identity";
import {
  VAULT_NOT_RECIPIENT_GUIDANCE,
  VAULT_NOT_SET_UP_GUIDANCE,
  forgetCachedVaultKey,
  grantRecipient,
  orgVaultExists,
  unlockVaultKeyInteractive,
} from "./vault-access";

import type { ApiClient } from "../services/api-client";

/**
 * Vault access for `credentials robot create --grant`, unlocked BEFORE the
 * robot is minted.
 *
 * The grant used to unlock the vault after the robot existed and swallow any
 * failure into a warning, so the robot was always created. When the vault key
 * cache was cold (every rotation clears it) and the run could not prompt (a
 * script, an agent, `--json`), the grant was skipped and, in JSON mode, the
 * warning was suppressed too: `granted: false` was the only trace. Unlocking
 * first turns that into an error while there is still nothing to clean up.
 *
 * Membership is checked before the unlock. A device that is not a vault
 * recipient, or an org with no vault, still gets its robot (a Maintainer may
 * mint one without being able to grant it), and the reason is reported. Once
 * the device is known to hold a wrap, any unlock failure (locked with no way
 * to prompt, a mistyped passphrase, a wrap it can no longer open) stops the
 * command before anything is created.
 */
export type RobotGrantPlan =
  | {
      readonly kind: "ready";
      readonly orgId: string;
      /** Whether env values live in their own vault, which needs a second grant. */
      readonly envCutOver: boolean;
    }
  | { readonly kind: "unavailable"; readonly reason: string };

export type RobotGrantSession = Extract<RobotGrantPlan, { readonly kind: "ready" }>;

const unlockFailure = (cause: unknown) =>
  new IdentityError({
    message:
      `Cannot grant the new robot vault access: ${formatCause(cause)} Nothing was created. ` +
      "Unlock the vault first (`better-update credentials unlock`), or pass --no-grant to " +
      "create the robot without vault access and grant it later.",
  });

/** Fail on a vault that is locked and cannot prompt; leave any other failure to the caller. */
const failIfLocked = <Value, Err extends { readonly _tag: string }, Req>(
  unlock: Effect.Effect<Value, Err, Req>,
) =>
  unlock.pipe(
    Effect.as<string | undefined>(undefined),
    Effect.catch((error) =>
      error._tag === "InteractiveProhibitedError"
        ? Effect.fail(unlockFailure(error))
        : Effect.succeed(formatCause(error)),
    ),
  );

/**
 * Why this device cannot grant credentials-vault access, or `undefined` when
 * it holds a wrap on the current vault. Network only: no passphrase involved.
 */
const vaultMembershipGap = (api: ApiClient) =>
  Effect.gen(function* () {
    if (!(yield* orgVaultExists(api))) {
      return VAULT_NOT_SET_UP_GUIDANCE;
    }
    const recipient = yield* activeRecipient;
    const { items } = yield* api.userEncryptionKeys.list();
    const own = items.find((key) => key.publicKey === recipient.publicKey);
    if (own === undefined) {
      return "This device's encryption key is not registered.";
    }
    return yield* api.orgVault.getWrap({ params: { keyId: own.id } }).pipe(
      Effect.as<string | undefined>(undefined),
      Effect.catchTag("NotFound", () => Effect.succeed(VAULT_NOT_RECIPIENT_GUIDANCE)),
    );
  });

/**
 * Unlock the credentials vault (and, after the env cutover, the env vault) so
 * the grants after creation run without a prompt. A device with no access is
 * reported as `unavailable`; a device with access that cannot unlock fails.
 */
export const prepareRobotGrant = (api: ApiClient) =>
  Effect.gen(function* () {
    const gap = yield* vaultMembershipGap(api);
    if (gap !== undefined) {
      return { kind: "unavailable", reason: gap } satisfies RobotGrantPlan;
    }
    const orgId = yield* getActiveOrgId(api);
    yield* unlockVaultKeyInteractive(api, { orgId }).pipe(Effect.mapError(unlockFailure));
    const envCutOver = yield* orgHasCutOver(api);
    // Any env failure other than a lock is left to the env grant, which reports it.
    yield* envCutOver ? failIfLocked(unlockEnvVaultKeyInteractive(api, orgId)) : Effect.void;
    return { kind: "ready", orgId, envCutOver } satisfies RobotGrantPlan;
  });

const findKey = (api: ApiClient, keyId: string | null) =>
  Effect.gen(function* () {
    const { items } = yield* api.userEncryptionKeys.list();
    const target = items.find((key) => key.id === keyId);
    if (target === undefined) {
      return yield* new IdentityError({
        message: "Robot's vault identity was not found.",
      });
    }
    return target;
  });

/**
 * Wrap the credentials-vault key to the robot's machine key. The key comes
 * from the cache {@link prepareRobotGrant} just filled. A `Conflict` means the
 * vault rotated since that key was cached (on another device): forget it,
 * unlock the current version, and try once more.
 */
export const grantRobotVault = (api: ApiClient, session: RobotGrantSession, keyId: string | null) =>
  Effect.gen(function* () {
    const target = yield* findKey(api, keyId);
    const grantOnce = unlockVaultKeyInteractive(api, { orgId: session.orgId }).pipe(
      Effect.flatMap((vault) => grantRecipient({ api, vault, target })),
    );
    yield* grantOnce.pipe(
      Effect.catchTag("Conflict", () =>
        forgetCachedVaultKey(session.orgId).pipe(Effect.andThen(grantOnce)),
      ),
    );
  });

/** Wrap the env-vault key to the robot's machine key (post-cutover orgs only). */
export const grantRobotEnvVault = (api: ApiClient, keyId: string | null) =>
  findKey(api, keyId).pipe(Effect.flatMap((target) => grantEnvRecipientIdempotent(api, target)));
