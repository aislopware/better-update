import { generateIdentity } from "@better-update/credentials-crypto";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { DEVICE_FILE, runCommandForTest } from "../../../tests/helpers/run-command";
import { VaultCache } from "../../services/vault-cache";
import { lockCommand, statusCommand, unlockCommand } from "./session";

import type { EnvVaultUnlock, unlockVaultSessions } from "../../application/vault-session-unlock";
import type { ApiClient } from "../../services/api-client";
import type { CachedVault } from "../../services/vault-cache";

const env = vi.hoisted(() => ({ outcome: { kind: "shared" } as EnvVaultUnlock }));

// The unlock itself needs a passphrase prompt.
vi.mock(import("../../application/vault-session-unlock"), () => ({
  unlockVaultSessions: (() => Effect.succeed(env.outcome)) as typeof unlockVaultSessions,
}));

const api = Effect.succeed({
  me: { get: () => Effect.succeed({ activeOrganization: { id: "org-1" } }) },
} as unknown as ApiClient);

const VAULT_KEY = new Uint8Array(32).fill(7);

const cacheWith = (cached: CachedVault | undefined) =>
  Layer.succeed(VaultCache, {
    get: () => Effect.succeed(cached),
    set: () => Effect.void,
    clear: () => Effect.void,
  });

const LOCKED = cacheWith(undefined);
const UNLOCKED = cacheWith({
  vault: { vaultKey: VAULT_KEY, vaultVersion: 1, keyId: "key-1" },
  remainingMs: 90_000,
});

/** The one document a command prints with --json. */
const resultOf = (
  command: typeof lockCommand | typeof statusCommand | typeof unlockCommand,
  layer: Layer.Layer<VaultCache>,
) =>
  runCommandForTest(command, [], { api, identity: DEVICE_FILE, layer }).pipe(
    Effect.map(({ exitCode, envelopes }) => {
      expect(exitCode).toBe(0);
      expect(envelopes).toHaveLength(1);
      return envelopes[0]?.data;
    }),
  );

describe("credentials status, unlock and lock with --json", () => {
  it.effect("status tells a locked vault from an unlocked one", () =>
    Effect.gen(function* () {
      expect(yield* resultOf(statusCommand, LOCKED)).toStrictEqual({
        identity: "device",
        unlocked: false,
        remainingMs: null,
      });
      expect(yield* resultOf(statusCommand, UNLOCKED)).toStrictEqual({
        identity: "device",
        unlocked: true,
        remainingMs: 90_000,
      });
    }),
  );

  it.effect("unlock says whether the key was cached and what became of the env vault", () =>
    Effect.gen(function* () {
      env.outcome = { kind: "failed", reason: "not a recipient" };
      expect(yield* resultOf(unlockCommand, LOCKED)).toStrictEqual({
        identity: "device",
        unlocked: true,
        remainingMs: null,
        cached: false,
        envVault: { kind: "failed", reason: "not a recipient" },
      });
      env.outcome = { kind: "unlocked" };
      expect(yield* resultOf(unlockCommand, UNLOCKED)).toStrictEqual({
        identity: "device",
        unlocked: true,
        remainingMs: 90_000,
        cached: true,
        envVault: { kind: "unlocked" },
      });
    }),
  );

  it.effect("lock confirms", () =>
    Effect.gen(function* () {
      expect(yield* resultOf(lockCommand, UNLOCKED)).toStrictEqual({ locked: true });
    }),
  );

  it.effect("a robot has nothing to unlock", () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Effect.promise(async () => generateIdentity());
      const run = (command: typeof statusCommand | typeof unlockCommand) =>
        runCommandForTest(command, [], {
          api,
          env: { BETTER_UPDATE_IDENTITY: privateKey },
          layer: LOCKED,
        });
      const robot = { identity: "robot", unlocked: true, remainingMs: null };
      expect((yield* run(statusCommand)).envelopes).toMatchObject([{ ok: true, data: robot }]);
      expect((yield* run(unlockCommand)).envelopes).toMatchObject([
        { ok: true, data: { ...robot, cached: false, envVault: null } },
      ]);
    }),
  );
});
