import {
  generateDek,
  generateIdentity,
  generateVaultKey,
  unwrapDek,
  unwrapVaultKey,
  wrapDek,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { fromBase64, toBase64 } from "@better-update/encoding";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import type { IdentityFile } from "@better-update/credentials-crypto";

import { InteractiveModeLive } from "../lib/interactive-mode";
import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { rotateEnvVault } from "./env-vault-rotation";

import type { ApiClient } from "../services/api-client";
import type { VaultCacheKey } from "../services/vault-cache";

/** The cached vault keys the rotation forgot, in place of the machine's own keychain. */
const forgotten = vi.hoisted((): VaultCacheKey[] => []);

vi.mock(import("../services/vault-cache"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    VaultCacheLive: Layer.succeed(actual.VaultCache, {
      get: () => Effect.succeed(undefined),
      set: () => Effect.void,
      clear: (key) =>
        Effect.sync(() => {
          forgotten.push(key);
        }),
    }),
  };
});

beforeEach(() => {
  forgotten.length = 0;
});

interface EnvWrapRow {
  readonly recipientKind: string;
  readonly recipientId: string;
  readonly wrappedKey: string;
}

interface RotatePayload {
  readonly fromVersion: number;
  readonly wraps: readonly EnvWrapRow[];
  readonly envDeks: readonly { readonly credentialId: string; readonly wrappedDek: string }[];
}

interface StubKey {
  readonly id: string;
  readonly publicKey: string;
  readonly fingerprint: string;
  readonly kind: string;
  readonly label: string;
}

const cliRuntimeStub = (env: Readonly<Record<string, string | undefined>>) =>
  Layer.succeed(CliRuntime, {
    argv: [],
    platform: "linux",
    cwd: Effect.succeed("/"),
    getEnv: (name: string) => Effect.succeed(env[name]),
    homeDirectory: Effect.succeed("/"),
    userName: Effect.succeed("test"),
    commandEnvironment: () => Effect.succeed({}),
    setExitCode: () => Effect.void,
  });

const identityStoreStub = (initial: IdentityFile | null) =>
  Layer.succeed(IdentityStore, {
    load: Effect.sync(() => initial),
    save: () => Effect.void,
    clear: Effect.void,
  });

describe("rotating the env vault with an excluded recipient", () => {
  it.effect("re-wraps every survivor but never the excluded machine key", () =>
    Effect.gen(function* () {
      // The caller is a machine identity (BETTER_UPDATE_IDENTITY), itself an env
      // recipient; the revoked robot and an offline recovery key are the others.
      const caller = yield* Effect.promise(async () => generateIdentity());
      const revokedRobot = yield* Effect.promise(async () => generateIdentity());
      const recovery = yield* Effect.promise(async () => generateIdentity());
      const envKey = generateVaultKey();
      const account = yield* Effect.promise(async () => generateIdentity());
      const dek = generateDek();
      const wrappedDek = toBase64(
        wrapDek({
          dek,
          vaultKey: envKey,
          binding: { orgId: "org-1", credentialId: "env-1", vaultVersion: 3, vaultKind: "env" },
        }),
      );
      const callerWrap = yield* Effect.promise(async () =>
        wrapVaultKey({ vaultKey: envKey, recipient: caller.publicKey }),
      );

      const keys: readonly StubKey[] = [
        {
          id: "key-caller",
          publicKey: caller.publicKey,
          fingerprint: caller.fingerprint,
          kind: "machine",
          label: "admin machine",
        },
        {
          id: "key-robot",
          publicKey: revokedRobot.publicKey,
          fingerprint: revokedRobot.fingerprint,
          kind: "machine",
          label: "revoked robot",
        },
        {
          id: "key-recovery",
          publicKey: recovery.publicKey,
          fingerprint: recovery.fingerprint,
          kind: "recovery",
          label: "recovery",
        },
      ];

      const captured: RotatePayload[] = [];
      const api = {
        me: {
          get: () => Effect.succeed({ activeOrganization: { id: "org-1" } }),
        },
        orgVault: {
          get: () => Effect.succeed({ envVaultCutoverAt: "2026-01-01T00:00:00Z" }),
        },
        userEncryptionKeys: {
          list: () => Effect.succeed({ items: keys }),
        },
        accountKeys: {
          list: () =>
            Effect.succeed({ items: [{ id: "account-1", agePublicKey: account.publicKey }] }),
        },
        envVault: {
          getWrap: () => Effect.succeed({ envVaultVersion: 3, wrappedKey: toBase64(callerWrap) }),
          listWraps: () =>
            Effect.succeed({
              envVaultVersion: 3,
              recipients: [
                { recipientKind: "machine", recipientId: "key-caller", createdAt: "" },
                { recipientKind: "machine", recipientId: "key-robot", createdAt: "" },
                { recipientKind: "recovery", recipientId: "key-recovery", createdAt: "" },
                { recipientKind: "account", recipientId: "account-1", createdAt: "" },
              ],
            }),
          listCredentialDeks: () =>
            Effect.succeed({
              envVaultVersion: 3,
              deks: [{ credentialId: "env-1", wrappedDek, vaultVersion: 3 }],
            }),
          rotate: ({ payload }: { readonly payload: RotatePayload }) => {
            captured.push(payload);
            return Effect.succeed({ envVaultVersion: payload.fromVersion + 1 });
          },
        },
      } as unknown as ApiClient;

      const rotated = yield* rotateEnvVault(api, { excludeKeyId: "key-robot" }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.mergeAll(
              cliRuntimeStub({ BETTER_UPDATE_IDENTITY: caller.privateKey }),
              DeviceUnlockMemoLive,
              identityStoreStub(null),
              InteractiveModeLive,
            ),
          ),
        ),
      );

      expect(rotated.envVaultVersion).toBe(4);
      expect(captured).toHaveLength(1);
      const [payload] = captured;
      expect(payload?.fromVersion).toBe(3);

      // The robot never receives the new key; every other recipient does.
      const wrappedIds = payload?.wraps.map((wrap) => wrap.recipientId).toSorted();
      expect(wrappedIds).toStrictEqual(["account-1", "key-caller", "key-recovery"]);

      // The survivors open one and the same key, and it is a NEW one: the robot
      // still holds the old key.
      const open = (recipientId: string, privateKey: string) =>
        Effect.promise(async () => {
          const row = payload?.wraps.find((wrap) => wrap.recipientId === recipientId);
          return unwrapVaultKey({ wrapped: fromBase64(row?.wrappedKey ?? ""), privateKey });
        });
      const newKey = yield* open("key-caller", caller.privateKey);
      expect(toBase64(newKey)).not.toBe(toBase64(envKey));
      expect(toBase64(yield* open("account-1", account.privateKey))).toBe(toBase64(newKey));

      // The env values stay readable under it, bound to the new version.
      expect(payload?.envDeks.map((entry) => entry.credentialId)).toStrictEqual(["env-1"]);
      const rekeyed = unwrapDek({
        wrappedDek: fromBase64(payload?.envDeks[0]?.wrappedDek ?? ""),
        vaultKey: newKey,
        binding: { orgId: "org-1", credentialId: "env-1", vaultVersion: 4, vaultKind: "env" },
      });
      expect(toBase64(rekeyed)).toBe(toBase64(dek));
      // The old key is dead, so it does not stay in the keychain.
      expect(forgotten).toStrictEqual([
        { orgId: "org-1", publicKey: caller.publicKey, vaultKind: "env" },
      ]);
    }),
  );

  it.effect("re-wraps the full recipient set when nothing is excluded", () =>
    Effect.gen(function* () {
      const caller = yield* Effect.promise(async () => generateIdentity());
      const recovery = yield* Effect.promise(async () => generateIdentity());
      const envKey = generateVaultKey();
      const callerWrap = yield* Effect.promise(async () =>
        wrapVaultKey({ vaultKey: envKey, recipient: caller.publicKey }),
      );
      const captured: RotatePayload[] = [];
      const api = {
        me: { get: () => Effect.succeed({ activeOrganization: { id: "org-1" } }) },
        orgVault: { get: () => Effect.succeed({ envVaultCutoverAt: "2026-01-01T00:00:00Z" }) },
        userEncryptionKeys: {
          list: () =>
            Effect.succeed({
              items: [
                {
                  id: "key-caller",
                  publicKey: caller.publicKey,
                  fingerprint: caller.fingerprint,
                  kind: "machine",
                  label: "admin machine",
                },
                {
                  id: "key-recovery",
                  publicKey: recovery.publicKey,
                  fingerprint: recovery.fingerprint,
                  kind: "recovery",
                  label: "recovery",
                },
              ],
            }),
        },
        accountKeys: { list: () => Effect.succeed({ items: [] }) },
        envVault: {
          getWrap: () => Effect.succeed({ envVaultVersion: 1, wrappedKey: toBase64(callerWrap) }),
          listWraps: () =>
            Effect.succeed({
              envVaultVersion: 1,
              recipients: [
                { recipientKind: "machine", recipientId: "key-caller", createdAt: "" },
                { recipientKind: "recovery", recipientId: "key-recovery", createdAt: "" },
              ],
            }),
          listCredentialDeks: () => Effect.succeed({ envVaultVersion: 1, deks: [] }),
          rotate: ({ payload }: { readonly payload: RotatePayload }) => {
            captured.push(payload);
            return Effect.succeed({ envVaultVersion: payload.fromVersion + 1 });
          },
        },
      } as unknown as ApiClient;

      yield* rotateEnvVault(api).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.mergeAll(
              cliRuntimeStub({ BETTER_UPDATE_IDENTITY: caller.privateKey }),
              DeviceUnlockMemoLive,
              identityStoreStub(null),
              InteractiveModeLive,
            ),
          ),
        ),
      );

      expect(captured[0]?.wraps.map((wrap) => wrap.recipientId).toSorted()).toStrictEqual([
        "key-caller",
        "key-recovery",
      ]);
    }),
  );
});
