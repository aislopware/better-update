import { Effect } from "effect";

import { formatCause } from "../lib/format-error";
import { orgHasCutOver, unlockEnvVaultKeyInteractive } from "./env-vault-access";
import { unlockVaultKeyInteractive } from "./vault-access";

import type { ApiClient } from "../services/api-client";

/** What happened to the env vault during `credentials unlock`. */
export type EnvVaultUnlock =
  /** Env values still live in the credentials vault (no cutover): its unlock covers them. */
  | { readonly kind: "shared" }
  /** The separate env-vault key is cached too. */
  | { readonly kind: "unlocked" }
  /** Post-cutover, but this device could not open the env vault. */
  | { readonly kind: "failed"; readonly reason: string };

/**
 * `credentials unlock`: cache the credentials-vault key and, once the org has
 * cut env values over to their own vault, the env-vault key as well.
 *
 * The two keys are cached under separate entries. Unlocking only the
 * credentials vault left the env entry cold, so the first `env pull` / `env
 * get` after an unlock asked for the device passphrase again. The second
 * unlock reuses the identity the first one opened (`DeviceUnlockMemo`), so this
 * still prompts once.
 *
 * An env failure does not fail the command: the credentials vault is unlocked
 * either way, and the caller reports the env outcome.
 */
export const unlockVaultSessions = (
  api: ApiClient,
  options: { readonly orgId: string; readonly cacheTtlMs?: number | undefined },
) =>
  Effect.gen(function* () {
    yield* unlockVaultKeyInteractive(api, options);
    if (!(yield* orgHasCutOver(api))) {
      const shared: EnvVaultUnlock = { kind: "shared" };
      return shared;
    }
    return yield* unlockEnvVaultKeyInteractive(api, options.orgId, options).pipe(
      Effect.as<EnvVaultUnlock>({ kind: "unlocked" }),
      Effect.catch((error) =>
        Effect.succeed<EnvVaultUnlock>({ kind: "failed", reason: formatCause(error) }),
      ),
    );
  });
