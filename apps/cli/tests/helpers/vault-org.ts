import { Conflict, Forbidden, NotFound } from "@better-update/api";
import {
  generateIdentity,
  generateVaultKey,
  unwrapVaultKey,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { fromBase64, toBase64 } from "@better-update/encoding";
import { NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import type { Identity } from "@better-update/credentials-crypto";

import { makeInteractiveModeLayer } from "../../src/lib/interactive-mode";
import { makeOutputModeLayer } from "../../src/lib/output-mode";
import { ApiClientService } from "../../src/services/api-client";
import { AuthStore } from "../../src/services/auth-store";
import { CliRuntime } from "../../src/services/cli-runtime";
import { ConfigStore } from "../../src/services/config-store";
import { DeviceUnlockMemoLive } from "../../src/services/device-unlock-memo";
import { IdentityStore } from "../../src/services/identity-store";

import type { ApiClient } from "../../src/services/api-client";

/**
 * Test support: an organization's vaults behind the API client, with real keys, so
 * a test can ask who opens a vault after a command instead of reading payloads.
 */

type KeyKind = "device" | "machine" | "recovery";

interface TestKey {
  readonly id: string;
  readonly kind: KeyKind;
  readonly publicKey: string;
  readonly fingerprint: string;
  readonly label: string;
}

interface Wrap {
  readonly recipientKind: string;
  readonly recipientId: string;
  readonly wrappedKey: string;
}

interface VaultState {
  version: number;
  pending: boolean;
  wraps: readonly Wrap[];
}

interface RotatedVersions {
  readonly vaultVersion: number;
  readonly envVaultVersion: number;
}

type VaultName = "credentials" | "env";

interface Member {
  readonly id: string;
  readonly kind: KeyKind;
  readonly identity: Identity;
}

const NOT_FOUND = new NotFound({ message: "Vault not initialized" });
const STALE = new Conflict({ message: "Vault version changed since read; re-fetch and retry" });

const FORBIDDEN = new Forbidden({ message: "Insufficient permission: vaultAccess:delete on org" });

export const makeOrg = Effect.gen(function* () {
  const identities = yield* Effect.promise(async () =>
    Promise.all([
      generateIdentity(),
      generateIdentity(),
      generateIdentity(),
      generateIdentity(),
      generateIdentity(),
    ]),
  );
  const [admin, laptop, robot, recovery, orphan] = identities;
  const members = {
    // The identity the CLI runs as.
    admin: { id: "key-admin", kind: "machine", identity: admin },
    laptop: { id: "key-laptop", kind: "device", identity: laptop },
    robot: { id: "key-robot", kind: "machine", identity: robot },
    recovery: { id: "key-recovery", kind: "recovery", identity: recovery },
    orphan: { id: "key-orphan", kind: "recovery", identity: orphan },
  } as const satisfies Record<string, Member>;

  const toKey = ({ id, kind, identity }: Member): TestKey => ({
    id,
    kind,
    publicKey: identity.publicKey,
    fingerprint: identity.fingerprint,
    label: id,
  });
  const state = {
    // Newest first, as the server lists them.
    keys: Object.values(members).map(toKey).toReversed() as readonly TestKey[],
    vaults: { credentials: undefined, env: undefined } as Record<VaultName, VaultState | undefined>,
    robotRevoked: false,
    /** The server drops a deleted robot's wraps and asks for a rotation. */
    dropsRobotWraps: true,
    /** Whether the server lets the caller rotate a vault, and what its profile says. */
    mayRotate: true,
    profileMayRotate: true,
    calls: [] as string[],
    /** Fail the call of that name with a Conflict. */
    failing: new Set<string>(),
  };

  /** A vault under a new key, open to `holders`. */
  const setVault = (name: VaultName, holders: readonly Member[]) =>
    Effect.gen(function* () {
      const vaultKey = generateVaultKey();
      const wraps = yield* Effect.promise(async () =>
        Promise.all(
          holders.map(async ({ id, kind, identity }) => ({
            recipientKind: kind,
            recipientId: id,
            wrappedKey: toBase64(await wrapVaultKey({ vaultKey, recipient: identity.publicKey })),
          })),
        ),
      );
      state.vaults[name] = { version: 1, pending: false, wraps };
    });

  /** Whether `identity` can open the vault's current key. */
  const opens = (name: VaultName, identity: { readonly privateKey: string }) =>
    Effect.promise(async () => {
      const attempts = await Promise.allSettled(
        (state.vaults[name]?.wraps ?? []).map(async (wrap) =>
          unwrapVaultKey({
            wrapped: fromBase64(wrap.wrappedKey),
            privateKey: identity.privateKey,
          }),
        ),
      );
      return attempts.some((attempt) => attempt.status === "fulfilled");
    });

  const call = <Value, Err>(name: string, answer: () => Effect.Effect<Value, Err>) =>
    Effect.suspend((): Effect.Effect<Value, Err | Conflict> => {
      state.calls.push(name);
      return state.failing.has(name) ? Effect.fail(STALE) : answer();
    });
  const withVault = <Value>(
    name: VaultName,
    use: (vault: VaultState) => Effect.Effect<Value, Conflict | Forbidden | NotFound>,
  ) => {
    const vault = state.vaults[name];
    return vault === undefined ? Effect.fail(NOT_FOUND) : use(vault);
  };
  const findWrap = (vault: VaultState, id: string): Effect.Effect<Wrap, NotFound> => {
    const wrap = vault.wraps.find((entry) => entry.recipientId === id);
    return wrap === undefined ? Effect.fail(NOT_FOUND) : Effect.succeed(wrap);
  };
  const kindOf = (id: string) => state.keys.find((key) => key.id === id)?.kind ?? "device";
  const addWrap = (name: VaultName, version: number, wrap: Wrap) =>
    withVault(name, (vault) => {
      if (
        vault.version !== version ||
        vault.wraps.some((held) => held.recipientId === wrap.recipientId)
      ) {
        return Effect.fail(STALE);
      }
      vault.wraps = [...vault.wraps, wrap];
      return Effect.succeed({});
    });
  const rotate = (name: VaultName, fromVersion: number, wraps: readonly Wrap[]) =>
    withVault(name, (vault): Effect.Effect<RotatedVersions, Conflict | Forbidden> => {
      if (!state.mayRotate) {
        return Effect.fail(FORBIDDEN);
      }
      if (vault.version !== fromVersion) {
        return Effect.fail(STALE);
      }
      state.vaults[name] = { version: fromVersion + 1, pending: false, wraps };
      return Effect.succeed({ vaultVersion: fromVersion + 1, envVaultVersion: fromVersion + 1 });
    });

  const api = {
    me: {
      get: () =>
        Effect.succeed({
          activeOrganization: { id: "org-example" },
          canViewVaultAccess: state.profileMayRotate,
        }),
    },
    accountKeys: { list: () => Effect.succeed({ items: [] }) },
    userEncryptionKeys: {
      list: () => call("keys.list", () => Effect.succeed({ items: state.keys })),
      register: ({ payload }: { readonly payload: Omit<TestKey, "id"> }) =>
        call("keys.register", () => {
          const key = { ...payload, id: "key-registered" };
          state.keys = [key, ...state.keys];
          return Effect.succeed(key);
        }),
    },
    orgVault: {
      get: () =>
        withVault("credentials", (vault) =>
          Effect.succeed({
            vaultVersion: vault.version,
            rotationPending: vault.pending,
            envVaultCutoverAt: state.vaults.env === undefined ? null : "2026-01-01T00:00:00Z",
            envVaultVersion: state.vaults.env?.version ?? 1,
            envRotationPending: state.vaults.env?.pending ?? false,
          }),
        ),
      listWraps: () =>
        call("vault.listWraps", () =>
          withVault("credentials", (vault) =>
            Effect.succeed({
              vaultVersion: vault.version,
              recipients: vault.wraps.map((wrap) => ({ userEncryptionKeyId: wrap.recipientId })),
            }),
          ),
        ),
      getWrap: ({ params }: { readonly params: { readonly keyId: string } }) =>
        withVault("credentials", (vault) =>
          findWrap(vault, params.keyId).pipe(
            Effect.map(({ wrappedKey }) => ({ vaultVersion: vault.version, wrappedKey })),
          ),
        ),
      addWrap: ({ payload }: any) =>
        call("vault.addWrap", () =>
          addWrap("credentials", payload.vaultVersion, {
            recipientKind: kindOf(payload.wrap.userEncryptionKeyId),
            recipientId: payload.wrap.userEncryptionKeyId,
            wrappedKey: payload.wrap.wrappedKey,
          }),
        ),
      listCredentialDeks: () => Effect.succeed({ deks: [] }),
      rotate: ({ payload }: any) =>
        call("vault.rotate", () =>
          rotate(
            "credentials",
            payload.fromVersion,
            payload.recipientWraps.map((wrap: any) => ({
              recipientKind: kindOf(wrap.userEncryptionKeyId),
              recipientId: wrap.userEncryptionKeyId,
              wrappedKey: wrap.wrappedKey,
            })),
          ),
        ),
    },
    envVault: {
      listWraps: () =>
        withVault("env", (vault) =>
          Effect.succeed({ envVaultVersion: vault.version, recipients: vault.wraps }),
        ),
      getWrap: ({ params }: { readonly params: { readonly recipientId: string } }) =>
        withVault("env", (vault) =>
          findWrap(vault, params.recipientId).pipe(
            Effect.map(({ wrappedKey }) => ({ envVaultVersion: vault.version, wrappedKey })),
          ),
        ),
      addWrap: ({ payload }: any) =>
        call("env.addWrap", () => addWrap("env", payload.envVaultVersion, payload.wrap)),
      listCredentialDeks: () => Effect.succeed({ deks: [] }),
      rotate: ({ payload }: any) =>
        call("env.rotate", () => rotate("env", payload.fromVersion, payload.wraps)),
    },
    "robot-accounts": {
      list: () =>
        Effect.succeed({
          items: state.robotRevoked
            ? []
            : [{ id: "robot-1", name: "ci", userEncryptionKeyId: members.robot.id }],
        }),
      revoke: () =>
        call("robot.revoke", () => {
          state.robotRevoked = true;
          for (const vault of Object.values(state.vaults)) {
            if (vault !== undefined && state.dropsRobotWraps) {
              const kept = vault.wraps.filter((wrap) => wrap.recipientId !== members.robot.id);
              vault.pending = kept.length < vault.wraps.length;
              vault.wraps = kept;
            }
          }
          return Effect.succeed({ deleted: 1 });
        }),
    },
  } as unknown as ApiClient;

  return { api, members, state, setVault, opens };
});

type TestOrg = Effect.Success<typeof makeOrg>;

/** Everything a credentials command needs, acting as `identity`. */
const services = (
  api: ApiClient,
  identity: Identity,
  { json, interactive }: { readonly json: boolean; readonly interactive: boolean },
  exitCodes: number[],
) =>
  Layer.mergeAll(
    NodeServices.layer,
    FetchHttpClient.layer,
    makeInteractiveModeLayer(interactive),
    makeOutputModeLayer(json),
    DeviceUnlockMemoLive,
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: "linux",
      cwd: Effect.succeed("/"),
      getEnv: (name: string) =>
        Effect.succeed(name === "BETTER_UPDATE_IDENTITY" ? identity.privateKey : undefined),
      homeDirectory: Effect.succeed("/"),
      userName: Effect.succeed("test"),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: (code) => Effect.sync(() => exitCodes.push(code)),
    }),
    Layer.succeed(IdentityStore, {
      load: Effect.sync(() => null),
      save: () => Effect.void,
      clear: Effect.void,
    }),
    Layer.succeed(ApiClientService, {
      get: Effect.succeed(api),
    } as unknown as typeof ApiClientService.Service),
    Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
    Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
  );

interface Envelope {
  readonly ok: boolean;
  readonly data?: any;
  readonly error?: { readonly tag: string; readonly message: string };
}

const collect = (target: string[]) => (line?: unknown) => {
  target.push(String(line));
};

/** Run a command the way the binary does and return what it wrote and its exit code. */
export const runCredentials = (
  org: TestOrg,
  command: Command.Command.Any,
  args: readonly string[],
  options: {
    readonly json?: boolean;
    /** Allow prompts, which the test must then answer with a mock. */
    readonly interactive?: boolean;
    readonly as?: Identity;
    /** Collects stderr while the command runs, to see what came before a request. */
    readonly stderr?: string[];
  } = {},
) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const stderr = options.stderr ?? [];
    const exitCodes: number[] = [];
    const terminal: Console.Console = {
      ...globalThis.console,
      log: collect(stdout),
      error: collect(stderr),
      warn: collect(stderr),
    };
    const json = options.json ?? true;
    const layer = services(
      org.api,
      options.as ?? org.members.admin.identity,
      { json, interactive: options.interactive ?? false },
      exitCodes,
    );
    const run = Command.runWith(command, {
      version: "0.0.0",
    });
    yield* (run(args) as Effect.Effect<void, never, Layer.Success<typeof layer>>).pipe(
      Effect.provide(layer),
      Effect.provideService(Console.Console, terminal),
    );
    return {
      exitCode: exitCodes.at(-1) ?? 0,
      stdout,
      stderr,
      envelopes: json ? stdout.map((line): Envelope => JSON.parse(line)) : [],
    };
  });
