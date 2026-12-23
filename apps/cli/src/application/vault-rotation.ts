import {
  generateVaultKey,
  unwrapDek,
  wrapDek,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { fromBase64, toBase64 } from "@better-update/encoding";
import { Effect } from "effect";

import type { UserEncryptionKey } from "@better-update/api";

import { getActiveOrgId } from "./credential-cipher";
import { forgetCachedVaultKey, unlockVaultKeyInteractive } from "./vault-access";
import { rewrapStoredDeks } from "./vault-dek-rewrap";

import type { ApiClient } from "../services/api-client";

/** A recipient the rotated vault key is re-wrapped to. */
export interface RotationRecipient {
  readonly userEncryptionKeyId: string;
  readonly publicKey: string;
}

export const toRotationRecipient = (key: UserEncryptionKey): RotationRecipient => ({
  userEncryptionKeyId: key.id,
  publicKey: key.publicKey,
});

/**
 * Re-key the org vault to `recipients`: generate a new vault key (v+1), unwrap
 * every credential + env-var DEK with the old key and re-wrap it under the new
 * one, re-wrap the new vault key to each recipient, then submit the rotation
 * atomically (the server CAS-guards on the current version and requires a
 * recovery recipient in the set). Drops every recipient not in `recipients`.
 *
 * Unlocks via the cache-aware path (reusing a live `credentials unlock` session),
 * then drops that cached key once the re-key lands — it is now stale, so the next
 * operation must re-unlock at the new version.
 */
export const rotateVaultTo = (args: {
  readonly api: ApiClient;
  readonly recipients: readonly RotationRecipient[];
}) =>
  Effect.gen(function* () {
    const orgId = yield* getActiveOrgId(args.api);
    const current = yield* unlockVaultKeyInteractive(args.api, { orgId });
    const newVaultKey = generateVaultKey();
    const newVersion = current.vaultVersion + 1;

    const { deks } = yield* args.api.orgVault.listCredentialDeks();
    const credentialDeks = yield* rewrapStoredDeks({
      api: args.api,
      vault: { kind: "credentials", version: current.vaultVersion },
      deks,
      rewrap: (dek) => {
        const raw = unwrapDek({
          wrappedDek: fromBase64(dek.wrappedDek),
          vaultKey: current.vaultKey,
          binding: {
            orgId,
            credentialId: dek.credentialId,
            vaultVersion: dek.vaultVersion,
            vaultKind: "credentials",
          },
        });
        return {
          credentialType: dek.credentialType,
          credentialId: dek.credentialId,
          wrappedDek: toBase64(
            wrapDek({
              dek: raw,
              vaultKey: newVaultKey,
              binding: {
                orgId,
                credentialId: dek.credentialId,
                vaultVersion: newVersion,
                vaultKind: "credentials",
              },
            }),
          ),
        };
      },
    });

    const recipientWraps = yield* Effect.forEach(
      args.recipients,
      (recipient) =>
        Effect.promise(async () => ({
          userEncryptionKeyId: recipient.userEncryptionKeyId,
          wrappedKey: toBase64(
            await wrapVaultKey({ vaultKey: newVaultKey, recipient: recipient.publicKey }),
          ),
        })),
      { concurrency: "unbounded" },
    );

    const rotated = yield* args.api.orgVault.rotate({
      payload: { fromVersion: current.vaultVersion, recipientWraps, credentialDeks },
    });
    yield* forgetCachedVaultKey(orgId);
    return rotated;
  });

/** The registered keys behind recipient ids; an id that is not a registered key is dropped. */
const resolveKeys = (keys: readonly UserEncryptionKey[], ids: readonly string[]) => {
  const byId = new Map(keys.map((key) => [key.id, key]));
  return ids.flatMap((id) => {
    const key = byId.get(id);
    return key === undefined ? [] : [key];
  });
};

/** The encryption keys currently holding the vault key, joined with their public keys. */
export const currentRecipients = (api: ApiClient) =>
  Effect.gen(function* () {
    const [{ recipients }, { items }] = yield* Effect.all(
      [api.orgVault.listWraps(), api.userEncryptionKeys.list()],
      { concurrency: "unbounded" },
    );
    return resolveKeys(
      items,
      recipients.map((recipient) => recipient.userEncryptionKeyId),
    );
  });

/** The keys that can open each vault. */
export interface VaultKeyHolders {
  readonly credentials: readonly UserEncryptionKey[];
  /** Empty while env values share the credentials vault. Account keys are not listed. */
  readonly env: readonly UserEncryptionKey[];
}

/** {@link currentRecipients} for the credentials and the env vault together. */
export const currentVaultHolders = (api: ApiClient) =>
  Effect.gen(function* () {
    const [credentials, env, { items }] = yield* Effect.all(
      [
        api.orgVault.listWraps(),
        api.envVault
          .listWraps()
          .pipe(Effect.catchTag("NotFound", () => Effect.succeed({ recipients: [] }))),
        api.userEncryptionKeys.list(),
      ],
      { concurrency: "unbounded" },
    );
    return {
      credentials: resolveKeys(
        items,
        credentials.recipients.map((recipient) => recipient.userEncryptionKeyId),
      ),
      env: resolveKeys(
        items,
        env.recipients.map((recipient) => recipient.recipientId),
      ),
    } satisfies VaultKeyHolders;
  });
