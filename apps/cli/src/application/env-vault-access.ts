import { unwrapVaultKey, wrapVaultKey } from "@better-update/credentials-crypto";
import { fromBase64, toBase64 } from "@better-update/encoding";
import { Effect } from "effect";

import type { UserEncryptionKey } from "@better-update/api";

import { IdentityError } from "../lib/exit-codes";
import { VaultCache, VaultCacheLive } from "../services/vault-cache";
import { getActiveOrgId, openVaultSessionInteractive } from "./credential-cipher";
import { activeRecipient, recipientKind } from "./identity";
import { unlockActivePrivateKey, unlockThroughCache } from "./vault-access";

import type { ApiClient } from "../services/api-client";
import type { VaultSession } from "./credential-cipher";
import type { EnvRecipient } from "./env-vault-rekey";
import type { UnlockedVault } from "./vault-access";

/**
 * Guidance when this device holds no env-vault wrap. Post-cutover the env vault is
 * a SEPARATE key from the credentials vault, so a device granted before
 * `access grant` covered both vaults may read credentials yet not be an env
 * recipient — an admin backfills it with `access grant-env`; a CI robot with
 * `robot grant-env`.
 */
export const ENV_VAULT_NOT_RECIPIENT_GUIDANCE =
  "This device isn't an env-vault recipient. Ask an admin to run `better-update credentials access grant-env <key id or fingerprint>` (see `credentials device list` for yours), or — for a CI robot — `better-update credentials robot grant-env <robot-id>`.";

/** `true` once the org has cut over to its separate env vault. */
export const orgHasCutOver = (api: ApiClient) =>
  api.orgVault.get().pipe(
    Effect.map((vault) => vault.envVaultCutoverAt !== null),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

/** A device, machine or recovery key as an env-vault recipient. */
export const toEnvRecipient = (key: UserEncryptionKey): EnvRecipient => ({
  recipientKind: key.kind,
  recipientId: key.id,
  recipient: key.publicKey,
});

/**
 * Wrap the (already-unlocked) env-vault key to another recipient — a member's
 * device, a robot's machine key, the caller's own account key — and push the wrap
 * row at the version it was unlocked from (the server CAS-rejects it if the env
 * vault rotated underneath). Mirrors `grantRecipient` on the credentials vault.
 */
export const grantEnvRecipient = (args: {
  readonly api: ApiClient;
  readonly vault: UnlockedVault;
  readonly target: EnvRecipient;
}) =>
  Effect.gen(function* () {
    const wrapped = yield* Effect.promise(async () =>
      wrapVaultKey({ vaultKey: args.vault.vaultKey, recipient: args.target.recipient }),
    );
    return yield* args.api.envVault.addWrap({
      payload: {
        envVaultVersion: args.vault.vaultVersion,
        wrap: {
          recipientKind: args.target.recipientKind,
          recipientId: args.target.recipientId,
          wrappedKey: toBase64(wrapped),
        },
      },
    });
  });

/**
 * Unlock the ENV-vault key for this device via its env wrap (post-cutover). The
 * env vault holds a DIFFERENT key from the credentials vault — wrapped to the same
 * device/recovery/machine recipients PLUS per-user account keys — so this mirrors
 * `unlockVaultKey` but reads the polymorphic `org_env_vault_key_wraps` row
 * keyed by this device's `(recipientKind, keyId)`. Split into a `…With` half for
 * the same reason as the credentials vault: the interactive path supplies a
 * private key the device already unlocked this run.
 */
const unlockEnvVaultKeyWith = (api: ApiClient, privateKey: string) =>
  Effect.gen(function* () {
    const recipient = yield* activeRecipient;
    const { items } = yield* api.userEncryptionKeys.list();
    const own = items.find((key) => key.publicKey === recipient.publicKey);
    if (!own) {
      return yield* new IdentityError({
        message:
          "This device's encryption key is not registered. Run `better-update credentials identity register` first.",
      });
    }
    const wrap = yield* api.envVault
      .getWrap({
        params: { recipientKind: recipientKind(recipient.source), recipientId: own.id },
      })
      .pipe(
        Effect.catchTag(
          "NotFound",
          () => new IdentityError({ message: ENV_VAULT_NOT_RECIPIENT_GUIDANCE }),
        ),
      );
    const vaultKey = yield* Effect.tryPromise({
      try: async () => unwrapVaultKey({ wrapped: fromBase64(wrap.wrappedKey), privateKey }),
      catch: () =>
        new IdentityError({
          message:
            "This device could not unwrap the env-vault key — its env access may have been revoked or rotated. Re-enroll or ask an admin to re-grant access.",
        }),
    });
    return { vaultKey, vaultVersion: wrap.envVaultVersion, keyId: own.id } satisfies UnlockedVault;
  });

/** {@link unlockEnvVaultKeyWith} with the private key resolved from the env (CI) or `passphrase`. */
export const unlockEnvVaultKey = (api: ApiClient, passphrase: string | undefined) =>
  unlockActivePrivateKey(passphrase).pipe(
    Effect.flatMap((privateKey) => unlockEnvVaultKeyWith(api, privateKey)),
  );

/**
 * Cache-aware env-vault unlock, mirroring `unlockVaultKeyInteractive` but on
 * the `"env"` cache namespace so the credentials and env vaults cache (and lock)
 * independently. A CI robot's env-sourced key is never cached. The prompt is
 * shared with the credentials vault via `unlockDeviceIdentityInteractive`, so
 * unlocking both vaults in one command asks for the passphrase once.
 *
 * `cacheTtlMs` overrides how long the key stays cached (default 15 min); only
 * `credentials unlock --duration` sets it. A caller that has just read the vault
 * passes its `envVaultVersion` as `currentVersion`, which saves the request that
 * checks a cached key against the server.
 */
export const unlockEnvVaultKeyInteractive = (
  api: ApiClient,
  orgId: string,
  options?: {
    readonly cacheTtlMs?: number | undefined;
    readonly currentVersion?: number | undefined;
  },
) =>
  Effect.gen(function* () {
    const recipient = yield* activeRecipient;
    if (recipient.source !== "file") {
      return yield* unlockEnvVaultKey(api, undefined);
    }
    const knownVersion = options?.currentVersion;
    return yield* unlockThroughCache({
      key: { orgId, publicKey: recipient.publicKey, vaultKind: "env" },
      cacheTtlMs: options?.cacheTtlMs,
      currentVersion:
        knownVersion === undefined
          ? Effect.suspend(() => api.orgVault.get()).pipe(
              Effect.map((vault): number | undefined => vault.envVaultVersion),
              Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
            )
          : Effect.succeed(knownVersion),
      unlock: (privateKey) => unlockEnvVaultKeyWith(api, privateKey),
    });
  });

/**
 * Forget this device's cached env-vault key for `orgId` — called after an env
 * rotation re-keys it, and when leaving an org. Explicit `orgId` for the same
 * reason as {@link forgetCachedVaultKey}.
 */
export const forgetCachedEnvVaultKey = (
  orgId: string,
): Effect.Effect<
  void,
  IdentityError,
  Effect.Services<ReturnType<typeof unlockEnvVaultKeyInteractive>>
> =>
  Effect.gen(function* () {
    const recipient = yield* activeRecipient;
    const cache = yield* VaultCache;
    yield* cache.clear({ orgId, publicKey: recipient.publicKey, vaultKind: "env" });
  }).pipe(Effect.provide(VaultCacheLive));

/**
 * Unlock the env vault from this device and wrap it to `target`, idempotently:
 * `grantRecipientIdempotent` for the env vault. A device key and an account key
 * live in different tables, so "already" compares the kind as well as the id.
 */
export const grantEnvRecipientIdempotent = (api: ApiClient, target: EnvRecipient) =>
  Effect.gen(function* () {
    // Resolved once and closed over: both attempts must name the SAME org.
    const orgId = yield* getActiveOrgId(api);
    const grantOnce = Effect.gen(function* () {
      const vault = yield* unlockEnvVaultKeyInteractive(api, orgId);
      yield* grantEnvRecipient({ api, vault, target });
      return "granted" as const;
    });
    return yield* grantOnce.pipe(
      Effect.catchTag("Conflict", () =>
        Effect.gen(function* () {
          const { recipients } = yield* api.envVault.listWraps();
          return recipients.some(
            (wrap) =>
              wrap.recipientKind === target.recipientKind &&
              wrap.recipientId === target.recipientId,
          )
            ? ("already" as const)
            : yield* grantOnce;
        }),
      ),
    );
  });

/**
 * Resolve the vault session env VALUES are sealed under, branched on the org's
 * cutover state. Pre-cutover (or no vault yet) env lives in the CREDENTIALS vault —
 * `openVaultSessionInteractive` returns a `"credentials"`-kind session, byte-for-
 * byte the pre-split behaviour. Once the org has cut over, env lives in its own
 * vault: unlock the env key and return an `"env"`-kind session so seal/open bind
 * the DEK to the env vault. Every env command (`set/get/pull/push/export/import`)
 * goes through this, so the cutover is transparent to them.
 */
export const openEnvVaultSessionInteractive = (api: ApiClient) =>
  Effect.gen(function* () {
    const vault = yield* api.orgVault
      .get()
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
    // No vault yet, or env still in the credentials vault → the credentials
    // session (its `"credentials"` kind keeps env byte-identical to pre-split).
    const cutoverAt = vault === null ? null : vault.envVaultCutoverAt;
    if (cutoverAt === null) {
      return yield* openVaultSessionInteractive(api);
    }
    const orgId = yield* getActiveOrgId(api);
    const ev = yield* unlockEnvVaultKeyInteractive(api, orgId, {
      currentVersion: vault?.envVaultVersion,
    });
    return { orgId, vault: ev, vaultKind: "env" } satisfies VaultSession;
  });
