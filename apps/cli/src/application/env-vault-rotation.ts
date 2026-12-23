import { generateVaultKey } from "@better-update/credentials-crypto";
import { Effect } from "effect";

import { IdentityError } from "../lib/exit-codes";
import { getActiveOrgId } from "./credential-cipher";
import { forgetCachedEnvVaultKey, unlockEnvVaultKeyInteractive } from "./env-vault-access";
import { rekeyEnvDek, wrapEnvKeyToRecipients } from "./env-vault-rekey";
import { rewrapStoredDeks } from "./vault-dek-rewrap";

import type { ApiClient } from "../services/api-client";
import type { EnvRecipient } from "./env-vault-rekey";

export interface EnvRotationOptions {
  /** Never wrap the new key to this device or machine key: how a revocation takes env access away. */
  readonly excludeKeyId?: string | undefined;
  /** Drop every recovery recipient and wrap the new key to this one instead. */
  readonly replaceRecovery?: EnvRecipient | undefined;
}

/**
 * Resolve the env vault's CURRENT recipients to the age recipients the new key is
 * wrapped to. The recipient set comes from `envVault.listWraps` (a member removal
 * already dropped the departing user's wraps server-side), and each id is resolved
 * to its public key: device/recovery/machine via `userEncryptionKeys`, account via
 * `accountKeys`. An id that no longer resolves (revoked) is dropped — the server
 * still enforces that a recovery recipient remains. {@link EnvRotationOptions} say
 * which of them the new key is withheld from.
 */
const rewrapSurvivingRecipients = (
  api: ApiClient,
  evKey: Uint8Array,
  { excludeKeyId, replaceRecovery }: EnvRotationOptions,
) =>
  Effect.gen(function* () {
    const { recipients } = yield* api.envVault.listWraps();
    const [{ items: keys }, { items: accounts }] = yield* Effect.all(
      [api.userEncryptionKeys.list(), api.accountKeys.list()],
      { concurrency: "unbounded" },
    );
    const keyById = new Map(keys.map((key) => [key.id, key.publicKey]));
    const accountById = new Map(accounts.map((account) => [account.id, account.agePublicKey]));
    const surviving = recipients.filter((wrap) =>
      wrap.recipientKind === "recovery" && replaceRecovery !== undefined
        ? false
        : wrap.recipientKind === "account" || wrap.recipientId !== excludeKeyId,
    );
    const resolved: EnvRecipient[] = surviving.flatMap((wrap) => {
      const recipient =
        wrap.recipientKind === "account"
          ? accountById.get(wrap.recipientId)
          : keyById.get(wrap.recipientId);
      return recipient === undefined
        ? []
        : [{ recipientKind: wrap.recipientKind, recipientId: wrap.recipientId, recipient }];
    });
    return yield* wrapEnvKeyToRecipients(
      evKey,
      replaceRecovery === undefined ? resolved : [...resolved, replaceRecovery],
    );
  });

/** Re-key every env DEK under the new env key, bumping it to the next env version. */
const rekeyEnvDeksForRotation = (
  api: ApiClient,
  params: {
    readonly orgId: string;
    readonly fromKey: Uint8Array;
    readonly fromVersion: number;
    readonly toKey: Uint8Array;
    readonly toVersion: number;
  },
) =>
  Effect.gen(function* () {
    const { deks } = yield* api.envVault.listCredentialDeks();
    return yield* rewrapStoredDeks({
      api,
      vault: { kind: "env", version: params.fromVersion },
      deks: deks.map(({ credentialId, wrappedDek, vaultVersion }) => ({
        credentialType: "envVarValue" as const,
        credentialId,
        wrappedDek,
        vaultVersion,
      })),
      rewrap: (dek) =>
        rekeyEnvDek({
          orgId: params.orgId,
          credentialId: dek.credentialId,
          wrappedDek: dek.wrappedDek,
          from: params.fromKey,
          fromVersion: dek.vaultVersion,
          fromKind: "env",
          to: params.toKey,
          toVersion: params.toVersion,
          toKind: "env",
        }),
    });
  });

/**
 * Rotate the env vault key: generate a new key at version+1, re-wrap it to the
 * current recipients, re-key every env DEK, and submit atomically (the server
 * compare-and-swaps on the env version). Clears the env rotation-pending flag a
 * member removal raised. Drops the now-stale cached env key afterwards.
 */
export const rotateEnvVault = (api: ApiClient, options: EnvRotationOptions = {}) =>
  Effect.gen(function* () {
    const orgId = yield* getActiveOrgId(api);
    const vault = yield* api.orgVault
      .get()
      .pipe(
        Effect.catchTag(
          "NotFound",
          () => new IdentityError({ message: "This organization has no credential vault yet." }),
        ),
      );
    // Defensive: born-forked orgs always have an env vault, so this only fires if
    // the vault row predates born-forked or was never initialized.
    if (vault.envVaultCutoverAt === null) {
      return yield* new IdentityError({
        message: "This organization's env vault is not initialized.",
      });
    }

    const current = yield* unlockEnvVaultKeyInteractive(api, orgId, {
      currentVersion: vault.envVaultVersion,
    });
    const toVersion = current.vaultVersion + 1;
    const newEvKey = generateVaultKey();
    const wraps = yield* rewrapSurvivingRecipients(api, newEvKey, options);
    const envDeks = yield* rekeyEnvDeksForRotation(api, {
      orgId,
      fromKey: current.vaultKey,
      fromVersion: current.vaultVersion,
      toKey: newEvKey,
      toVersion,
    });

    const rotated = yield* api.envVault.rotate({
      payload: { fromVersion: current.vaultVersion, wraps, envDeks },
    });
    yield* forgetCachedEnvVaultKey(orgId);
    return rotated;
  });
