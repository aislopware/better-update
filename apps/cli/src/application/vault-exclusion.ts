import { Effect, Result } from "effect";

import type { UserEncryptionKey } from "@better-update/api";

import { attemptStep } from "./attempt-step";
import { rotateEnvVault } from "./env-vault-rotation";
import { rotateVaultTo, toRotationRecipient } from "./vault-rotation";

import type { ApiClient } from "../services/api-client";
import type { VaultKeyHolders } from "./vault-rotation";

/** Which vaults a key can open. */
export interface HeldVaults {
  readonly credentials: boolean;
  readonly env: boolean;
}

export const heldVaults = (holders: VaultKeyHolders, keyId: string): HeldVaults => ({
  credentials: holders.credentials.some((key) => key.id === keyId),
  env: holders.env.some((key) => key.id === keyId),
});

/** The keys that stay in the vaults `keyId` is about to be rotated out of, each listed once. */
export const survivingHolders = (
  holders: VaultKeyHolders,
  keyId: string,
): readonly UserEncryptionKey[] => {
  const held = heldVaults(holders, keyId);
  const affected = [
    ...(held.credentials ? holders.credentials : []),
    ...(held.env ? holders.env : []),
  ];
  return [...new Map(affected.map((key) => [key.id, key])).values()].filter(
    (key) => key.id !== keyId,
  );
};

export interface VaultExclusion {
  /** Set once the credentials vault was rotated. */
  readonly vaultVersion?: number;
  /** Set once the env vault was rotated. */
  readonly envVaultVersion?: number;
  /** Why the first vault that was not rotated failed; the work stops there. */
  readonly failure?: unknown;
}

/**
 * Take a key's vault access away: rotate each vault it can open to that vault's
 * other holders. The two rotations are separate requests, so the result says how
 * far it got. A rerun finishes the rest, because it looks at what the key still
 * holds.
 */
export const excludeFromVaults = (args: {
  readonly api: ApiClient;
  readonly holders: VaultKeyHolders;
  readonly keyId: string;
}) =>
  Effect.gen(function* () {
    const { api, holders, keyId } = args;
    const held = heldVaults(holders, keyId);
    const credentials = held.credentials
      ? yield* attemptStep(
          rotateVaultTo({
            api,
            recipients: holders.credentials
              .filter((key) => key.id !== keyId)
              .map(toRotationRecipient),
          }),
        )
      : undefined;
    if (credentials !== undefined && Result.isFailure(credentials)) {
      return { failure: credentials.failure } satisfies VaultExclusion;
    }
    const rotated: VaultExclusion =
      credentials === undefined ? {} : { vaultVersion: credentials.success.vaultVersion };
    if (!held.env) {
      return rotated;
    }
    const env = yield* attemptStep(rotateEnvVault(api, { excludeKeyId: keyId }));
    return Result.isFailure(env)
      ? { ...rotated, failure: env.failure }
      : { ...rotated, envVaultVersion: env.success.envVaultVersion };
  });
