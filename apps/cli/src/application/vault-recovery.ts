import {
  deriveRecipient,
  generateIdentity,
  unwrapVaultKey,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { fromBase64, toBase64 } from "@better-update/encoding";
import { Effect } from "effect";

import type { UserEncryptionKey } from "@better-update/api";
import type { Result } from "effect";

import { IdentityError } from "../lib/exit-codes";
import { attemptStep } from "./attempt-step";
import { orgHasCutOver } from "./env-vault-access";
import { RECOVERY_LABEL } from "./vault-bootstrap";

import type { ApiClient } from "../services/api-client";

/** What the recovery key did for one vault. */
export type VaultRestore =
  /** This device holds the vault key again. */
  | "restored"
  /** It already did, so there was nothing to do. */
  | "already"
  /** The vault is not wrapped to this recovery key, for example after `recovery rotate`. */
  | "superseded";

/** The outcome per vault; `env` is `undefined` while env values share the credentials vault. */
export interface VaultRecovery {
  readonly credentials: Result.Result<VaultRestore, unknown>;
  readonly env: Result.Result<VaultRestore, unknown> | undefined;
}

/**
 * The org's registered recovery key that `privateKey` belongs to. It is matched by
 * the public key derived from it: an org can list several recovery keys, and one
 * that a declined or failed run left behind opens no vault.
 */
export const findRecoveryKey = (keys: readonly UserEncryptionKey[], privateKey: string) =>
  Effect.gen(function* () {
    const publicKey = yield* Effect.tryPromise({
      try: async () => deriveRecipient(privateKey),
      catch: () =>
        new IdentityError({
          message:
            "That is not a valid recovery private key. Paste the whole AGE-SECRET-KEY-… line.",
        }),
    });
    const match = keys.find((key) => key.kind === "recovery" && key.publicKey === publicKey);
    if (match === undefined) {
      return yield* new IdentityError({
        message: "This private key is not a recovery key of the active organization.",
      });
    }
    return match;
  });

interface WrappedKey {
  readonly version: number;
  readonly wrappedKey: string;
}

/** Open one vault with the recovery key and wrap it to this device. */
const restoreVault = <HoldersErr, HoldersReq, GetErr, GetReq, AddErr, AddReq>(args: {
  readonly recoveryKeyId: string;
  readonly recoveryPrivateKey: string;
  readonly own: UserEncryptionKey;
  /** The ids holding a wrap at the vault's current version. */
  readonly holders: Effect.Effect<readonly string[], HoldersErr, HoldersReq>;
  readonly getWrap: Effect.Effect<WrappedKey, GetErr, GetReq>;
  readonly addWrap: (wrap: WrappedKey) => Effect.Effect<unknown, AddErr, AddReq>;
}) =>
  Effect.gen(function* () {
    const holders = yield* args.holders;
    if (holders.includes(args.own.id)) {
      return "already" satisfies VaultRestore;
    }
    if (!holders.includes(args.recoveryKeyId)) {
      return "superseded" satisfies VaultRestore;
    }
    const wrap = yield* args.getWrap;
    const vaultKey = yield* Effect.tryPromise({
      try: async () =>
        unwrapVaultKey({
          wrapped: fromBase64(wrap.wrappedKey),
          privateKey: args.recoveryPrivateKey,
        }),
      catch: () =>
        new IdentityError({
          message: "The recovery key could not open the vault key that is stored for it.",
        }),
    });
    const wrapped = yield* Effect.promise(async () =>
      wrapVaultKey({ vaultKey, recipient: args.own.publicKey }),
    );
    yield* args.addWrap({ version: wrap.version, wrappedKey: toBase64(wrapped) });
    return "restored" satisfies VaultRestore;
  });

/**
 * Give `own` access to both vaults with the offline recovery key. Each vault is
 * tried whatever happens to the other: the key may open only one of them, and a
 * device may already hold one.
 */
export const recoverVaults = (args: {
  readonly api: ApiClient;
  readonly recovery: UserEncryptionKey;
  readonly recoveryPrivateKey: string;
  readonly own: UserEncryptionKey;
}) =>
  Effect.gen(function* () {
    const { api, recovery, recoveryPrivateKey, own } = args;
    const keys = { recoveryKeyId: recovery.id, recoveryPrivateKey, own };
    const cutOver = yield* orgHasCutOver(api);
    const credentials = yield* attemptStep(
      restoreVault({
        ...keys,
        holders: api.orgVault
          .listWraps()
          .pipe(Effect.map(({ recipients }) => recipients.map((wrap) => wrap.userEncryptionKeyId))),
        getWrap: api.orgVault
          .getWrap({ params: { keyId: recovery.id } })
          .pipe(
            Effect.map(({ vaultVersion, wrappedKey }) => ({ version: vaultVersion, wrappedKey })),
          ),
        addWrap: ({ version, wrappedKey }) =>
          api.orgVault.addWrap({
            payload: {
              vaultVersion: version,
              wrap: { userEncryptionKeyId: own.id, wrappedKey },
            },
          }),
      }),
    );
    const env = cutOver
      ? yield* attemptStep(
          restoreVault({
            ...keys,
            holders: api.envVault
              .listWraps()
              .pipe(Effect.map(({ recipients }) => recipients.map((wrap) => wrap.recipientId))),
            getWrap: api.envVault
              .getWrap({ params: { recipientKind: "recovery", recipientId: recovery.id } })
              .pipe(
                Effect.map(({ envVaultVersion, wrappedKey }) => ({
                  version: envVaultVersion,
                  wrappedKey,
                })),
              ),
            addWrap: ({ version, wrappedKey }) =>
              api.envVault.addWrap({
                payload: {
                  envVaultVersion: version,
                  wrap: { recipientKind: own.kind, recipientId: own.id, wrappedKey },
                },
              }),
          }),
        )
      : undefined;
    return { credentials, env } satisfies VaultRecovery;
  });

/** Generate a recovery key and register its public half. It opens nothing until a rotation wraps to it. */
export const mintRecoveryKey = (api: ApiClient) =>
  Effect.gen(function* () {
    const identity = yield* Effect.promise(async () => generateIdentity());
    const registered = yield* api.userEncryptionKeys.register({
      payload: {
        kind: "recovery",
        publicKey: identity.publicKey,
        label: RECOVERY_LABEL,
        fingerprint: identity.fingerprint,
      },
    });
    return { ...identity, id: registered.id };
  });
