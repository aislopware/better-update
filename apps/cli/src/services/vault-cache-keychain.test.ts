import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { CliRuntime } from "./cli-runtime";
import { cacheAccount, legacyCacheAccounts, VaultCache, VaultCacheLive } from "./vault-cache";

import type { UnlockedVault } from "../application/vault-access";

// `Bun.secrets` and the `security` tool are both replaced: these tests must never reach
// the keychain of the machine they run on.

const mocks = vi.hoisted(() => ({
  execFile:
    vi.fn<(file: string, args: readonly string[], done: (error: Error | null) => void) => void>(),
}));

vi.mock(import("node:child_process"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, execFile: mocks.execFile as unknown as typeof actual.execFile };
});

const KEY = { orgId: "org_1", publicKey: "age1example" };
const vault: UnlockedVault = { vaultKey: new Uint8Array(32), vaultVersion: 3, keyId: "key_1" };

interface SecretName {
  readonly service: string;
  readonly name: string;
}

let entries = new Map<string, string>();
const secrets = {
  get: vi.fn<(secret: SecretName) => Promise<string | null>>(),
  set: vi.fn<(secret: SecretName & { readonly value: string }) => Promise<void>>(),
  delete: vi.fn<(secret: SecretName) => Promise<boolean>>(),
};

beforeEach(() => {
  entries = new Map();
  secrets.get.mockImplementation(async ({ name }) => entries.get(name) ?? null);
  secrets.set.mockImplementation(async ({ name, value }) => {
    entries.set(name, value);
  });
  secrets.delete.mockImplementation(async ({ name }) => entries.delete(name));
  mocks.execFile.mockImplementation((_file, _args, done) => {
    done(null);
  });
  vi.stubGlobal("Bun", { secrets });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const withCache = <Success>(
  use: (cache: VaultCache["Service"]) => Effect.Effect<Success>,
  noCache?: string,
) =>
  VaultCache.pipe(
    Effect.flatMap(use),
    Effect.provide(
      VaultCacheLive.pipe(
        Layer.provide(
          Layer.succeed(CliRuntime, {
            argv: [],
            platform: "linux",
            cwd: Effect.succeed("/"),
            getEnv: (name: string) =>
              Effect.succeed(name === "BETTER_UPDATE_NO_CACHE" ? noCache : undefined),
            homeDirectory: Effect.succeed("/"),
            userName: Effect.succeed("example"),
            commandEnvironment: () => Effect.succeed({}),
            setExitCode: () => Effect.void,
          }),
        ),
      ),
    ),
  );

describe("the vault key in the OS keychain", () => {
  it.effect("is read back until it is cleared, and then no entry is left", () =>
    Effect.gen(function* () {
      yield* withCache((cache) => cache.set(KEY, vault));
      expect([...entries.keys()]).toStrictEqual([cacheAccount(KEY)]);
      expect(yield* withCache((cache) => cache.get(KEY))).toMatchObject({ vault });

      for (const name of legacyCacheAccounts(KEY)) {
        entries.set(name, "from an older version");
      }
      yield* withCache((cache) => cache.clear(KEY));
      expect([...entries.keys()]).toStrictEqual([]);
      expect(yield* withCache((cache) => cache.get(KEY))).toBeUndefined();
    }),
  );

  it.effect("stays untouched while BETTER_UPDATE_NO_CACHE is set", () =>
    Effect.gen(function* () {
      yield* withCache((cache) => cache.set(KEY, vault));
      vi.clearAllMocks();

      expect(yield* withCache((cache) => cache.get(KEY), "1")).toBeUndefined();
      yield* withCache((cache) => cache.set(KEY, { ...vault, vaultVersion: 4 }), "1");
      expect(secrets.get).not.toHaveBeenCalled();
      expect(secrets.set).not.toHaveBeenCalled();
      expect(mocks.execFile).not.toHaveBeenCalled();
    }),
  );
});
