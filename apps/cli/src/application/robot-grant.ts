import { Effect } from "effect";

import { IdentityError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { getActiveOrgId } from "./credential-cipher";
import {
  grantEnvRecipientIdempotent,
  orgHasCutOver,
  unlockEnvVaultKeyInteractive,
} from "./env-vault-access";
import {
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
 * Only that case fails. A device that is not a vault recipient, or an org with
 * no vault, still gets its robot (a Maintainer may mint one without being able
 * to grant it), and the reason is reported.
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

const lockedFailure = (cause: unknown) =>
  new IdentityError({
    message:
      `Cannot grant the new robot vault access: ${formatCause(cause)} Nothing was created. ` +
      "Unlock the vault first (`better-update credentials unlock`), or pass --no-grant to " +
      "create the robot without vault access and grant it later.",
  });

/** Fail on a vault that is locked and cannot prompt; turn any other unlock failure into its reason. */
const failIfLocked = <Value, Err extends { readonly _tag: string }, Req>(
  unlock: Effect.Effect<Value, Err, Req>,
) =>
  unlock.pipe(
    Effect.as<string | undefined>(undefined),
    Effect.catch((error) =>
      error._tag === "InteractiveProhibitedError"
        ? Effect.fail(lockedFailure(error))
        : Effect.succeed(formatCause(error)),
    ),
  );

/**
 * Unlock the credentials vault (and, after the env cutover, the env vault) so
 * the grants after creation run without a prompt. Fails only when a vault is
 * locked and this run cannot ask for the passphrase.
 */
export const prepareRobotGrant = (api: ApiClient) =>
  Effect.gen(function* () {
    if (!(yield* orgVaultExists(api))) {
      return { kind: "unavailable", reason: VAULT_NOT_SET_UP_GUIDANCE } satisfies RobotGrantPlan;
    }
    const orgId = yield* getActiveOrgId(api);
    const unavailable = yield* failIfLocked(unlockVaultKeyInteractive(api, { orgId }));
    if (unavailable !== undefined) {
      return { kind: "unavailable", reason: unavailable } satisfies RobotGrantPlan;
    }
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
