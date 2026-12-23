import {
  generateIdentity,
  generateVaultKey,
  sealIdentity,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { toBase64 } from "@better-update/encoding";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { cacheAccount, decodeCacheEntry, encodeCacheEntry } from "../services/vault-cache";
import { openEnvVaultSessionInteractive, unlockEnvVaultKeyInteractive } from "./env-vault-access";
import { unlockVaultKeyInteractive } from "./vault-access";

import type { ApiClient } from "../services/api-client";

const mocks = vi.hoisted(() => ({ promptPassword: vi.fn<() => string>() }));

vi.mock(import("../lib/prompts"), async (importOriginal) => ({
  ...(await importOriginal()),
  promptPassword: () => Effect.sync(() => mocks.promptPassword()),
}));

// Clearing an entry on macOS also runs the `security` tool; keep the test off the
// real keychain.
vi.mock(import("node:child_process"), async (importOriginal) => ({
  ...(await importOriginal()),
  execFile: ((_file: string, _args: readonly string[], done: (error: Error | null) => void) => {
    done(new Error("no such item"));
  }) as never,
}));

const ORG = "org-example";
const HOUR_MS = 60 * 60 * 1000;
const LIVE_VERSION = 2;

/** A keychain in memory behind `Bun.secrets`. */
const keychain = new Map<string, string>();

beforeEach(() => {
  keychain.clear();
  mocks.promptPassword.mockReset();
  vi.stubGlobal("Bun", {
    secrets: {
      get: async ({ name }: { name: string }) => keychain.get(name) ?? null,
      set: async ({ name, value }: { name: string; value: string }) => {
        keychain.set(name, value);
      },
      delete: async ({ name }: { name: string }) => keychain.delete(name),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const VAULTS = ["credentials", "env"] as const;

/** A device that is a recipient of both vaults at {@link LIVE_VERSION}. */
const setup = Effect.gen(function* () {
  const identity = yield* Effect.promise(async () => generateIdentity());
  const file = yield* Effect.promise(async () =>
    sealIdentity({
      privateKey: identity.privateKey,
      passphrase: "pw",
      kdfParams: { time: 1, memory: 256, parallelism: 1 },
    }),
  );
  const liveKey = generateVaultKey();
  const wrappedKey = toBase64(
    yield* Effect.promise(async () =>
      wrapVaultKey({ vaultKey: liveKey, recipient: identity.publicKey }),
    ),
  );
  let reads = 0;
  const get = () => {
    reads += 1;
    return Effect.succeed({
      vaultVersion: LIVE_VERSION,
      envVaultVersion: LIVE_VERSION,
      envVaultCutoverAt: "2026-01-01T00:00:00Z",
    });
  };
  const api = {
    me: { get: () => Effect.succeed({ activeOrganization: { id: ORG } }) },
    userEncryptionKeys: {
      list: () => Effect.succeed({ items: [{ id: "key-1", publicKey: identity.publicKey }] }),
    },
    orgVault: { get, getWrap: () => Effect.succeed({ vaultVersion: LIVE_VERSION, wrappedKey }) },
    envVault: { getWrap: () => Effect.succeed({ envVaultVersion: LIVE_VERSION, wrappedKey }) },
  } as unknown as ApiClient;
  const layer = Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: "linux",
      cwd: Effect.succeed("/"),
      getEnv: () => Effect.sync((): string | undefined => undefined),
      homeDirectory: Effect.succeed("/"),
      userName: Effect.succeed("test"),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: () => Effect.void,
    }),
    Layer.succeed(IdentityStore, {
      load: Effect.sync(() => file),
      save: () => Effect.void,
      clear: Effect.void,
    }),
    makeInteractiveModeLayer(true),
    DeviceUnlockMemoLive,
  );
  const account = (vaultKind: (typeof VAULTS)[number]) =>
    cacheAccount({ orgId: ORG, publicKey: identity.publicKey, vaultKind });
  const cache = (
    vaultKind: (typeof VAULTS)[number],
    vaultVersion: number,
    vaultKey: Uint8Array,
  ) => {
    keychain.set(
      account(vaultKind),
      encodeCacheEntry(ORG, { vaultKey, vaultVersion, keyId: "key-1" }, 0, 3 * HOUR_MS),
    );
  };
  const unlock = (vaultKind: (typeof VAULTS)[number]) =>
    (vaultKind === "env"
      ? unlockEnvVaultKeyInteractive(api, ORG)
      : unlockVaultKeyInteractive(api, { orgId: ORG })
    ).pipe(Effect.provide(layer));
  return { api, vaultReads: () => reads, liveKey, layer, account, cache, unlock };
});

describe("a vault key cached in the keychain", () => {
  it.effect.each(VAULTS)("is dropped once another device rotated the %s vault", (kind) =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      fixture.cache(kind, LIVE_VERSION - 1, generateVaultKey());
      mocks.promptPassword.mockReturnValue("pw");

      const vault = yield* fixture.unlock(kind);

      expect(vault.vaultVersion).toBe(LIVE_VERSION);
      expect(toBase64(vault.vaultKey)).toBe(toBase64(fixture.liveKey));
      expect(mocks.promptPassword).toHaveBeenCalledTimes(1);
      // The rest of the chosen unlock duration is kept.
      const stored = decodeCacheEntry(keychain.get(fixture.account(kind)) ?? "", 0, ORG);
      expect(stored?.vault.vaultVersion).toBe(LIVE_VERSION);
      expect(stored?.remainingMs).toBe(3 * HOUR_MS);
    }),
  );

  it.effect.each(VAULTS)("is used while the %s vault is at its version", (kind) =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      fixture.cache(kind, LIVE_VERSION, fixture.liveKey);
      const vault = yield* fixture.unlock(kind);
      expect(toBase64(vault.vaultKey)).toBe(toBase64(fixture.liveKey));
      expect(mocks.promptPassword).not.toHaveBeenCalled();
    }),
  );

  it.effect("is checked against the vault an env session has already read", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      fixture.cache("env", LIVE_VERSION - 1, generateVaultKey());
      mocks.promptPassword.mockReturnValue("pw");
      const session = yield* openEnvVaultSessionInteractive(fixture.api).pipe(
        Effect.provide(fixture.layer),
      );
      expect(session.vault.vaultVersion).toBe(LIVE_VERSION);
      expect(fixture.vaultReads()).toBe(1);
    }),
  );
});
