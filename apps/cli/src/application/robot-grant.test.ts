import { Conflict, NotFound } from "@better-update/api";
import {
  generateIdentity,
  generateVaultKey,
  sealIdentity,
  unwrapVaultKey,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { fromBase64, toBase64 } from "@better-update/encoding";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer, Result } from "effect";

import type { IdentityFile } from "@better-update/credentials-crypto";

import { IdentityError } from "../lib/exit-codes";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { grantRobotVault, prepareRobotGrant } from "./robot-grant";
import { unlockVaultSessions } from "./vault-session-unlock";

import type { ApiClient } from "../services/api-client";

const mocks = vi.hoisted(() => ({
  promptPassword: vi.fn<() => string>(),
}));

vi.mock(import("../lib/prompts"), async (importOriginal) => ({
  ...(await importOriginal()),
  promptPassword: () => Effect.sync(() => mocks.promptPassword()),
}));

// Argon2id is deliberately expensive; tiny params keep the seal/open fast.
const fastKdf = { time: 1, memory: 256, parallelism: 1 };

interface AddWrapPayload {
  readonly vaultVersion: number;
  readonly wrap: { readonly userEncryptionKeyId: string; readonly wrappedKey: string };
}

interface ApiStub {
  /** `undefined` = the org has no vault; `null` = vault, no env cutover; a date = cut over. */
  readonly cutoverAt?: string | null;
  /** The env-vault wrap lookup fails (this device is not an env recipient). */
  readonly envWrapMissing?: boolean;
  readonly addWrap?: (payload: AddWrapPayload) => Effect.Effect<unknown, Conflict>;
}

const setup = Effect.gen(function* () {
  const device = yield* Effect.promise(async () => generateIdentity());
  const robot = yield* Effect.promise(async () => generateIdentity());
  const file = yield* Effect.promise(async () =>
    sealIdentity({ privateKey: device.privateKey, passphrase: "pw", kdfParams: fastKdf }),
  );
  const vaultKey = generateVaultKey();
  const envKey = generateVaultKey();
  const [vaultWrap, envWrap] = yield* Effect.promise(async () =>
    Promise.all([
      wrapVaultKey({ vaultKey, recipient: device.publicKey }),
      wrapVaultKey({ vaultKey: envKey, recipient: device.publicKey }),
    ]),
  );
  const buildApi = (stub: ApiStub): ApiClient =>
    ({
      me: { get: () => Effect.succeed({ activeOrganization: { id: "org-example" } }) },
      userEncryptionKeys: {
        list: () =>
          Effect.succeed({
            items: [
              { id: "key-device", publicKey: device.publicKey, kind: "device", label: "laptop" },
              { id: "key-robot", publicKey: robot.publicKey, kind: "machine", label: "ci-robot" },
            ],
          }),
      },
      orgVault: {
        get: () =>
          stub.cutoverAt === undefined
            ? Effect.fail(new NotFound({ message: "Vault not initialized" }))
            : Effect.succeed({ envVaultCutoverAt: stub.cutoverAt }),
        getWrap: () => Effect.succeed({ vaultVersion: 3, wrappedKey: toBase64(vaultWrap) }),
        addWrap: ({ payload }: { readonly payload: AddWrapPayload }) =>
          stub.addWrap?.(payload) ?? Effect.succeed({}),
        listWraps: () => Effect.succeed({ recipients: [{ userEncryptionKeyId: "key-device" }] }),
      },
      envVault: {
        getWrap: () =>
          stub.envWrapMissing === true
            ? Effect.fail(new NotFound({ message: "No env wrap" }))
            : Effect.succeed({ envVaultVersion: 7, wrappedKey: toBase64(envWrap) }),
      },
    }) as unknown as ApiClient;
  return { file, robot, vaultKey, buildApi };
});

/**
 * A device identity on disk and no keychain (`BETTER_UPDATE_NO_CACHE`): every
 * unlock is a cache miss, exactly the state right after a vault rotation
 * cleared the cached key.
 */
const layers = (file: IdentityFile, interactive: boolean) =>
  Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: "linux",
      cwd: Effect.succeed("/"),
      getEnv: (name: string) => Effect.succeed(name === "BETTER_UPDATE_NO_CACHE" ? "1" : undefined),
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
    makeInteractiveModeLayer(interactive),
    DeviceUnlockMemoLive,
  );

beforeEach(() => {
  mocks.promptPassword.mockReset();
});

describe(prepareRobotGrant, () => {
  it.effect("fails before anything is minted when the vault is locked and cannot prompt", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const result = yield* Effect.result(
        prepareRobotGrant(fixture.buildApi({ cutoverAt: null })).pipe(
          Effect.provide(layers(fixture.file, false)),
        ),
      );

      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure).toBeInstanceOf(IdentityError);
        expect(result.failure.message).toContain("Nothing was created");
        expect(result.failure.message).toContain("--no-grant");
      }
      expect(mocks.promptPassword).not.toHaveBeenCalled();
    }),
  );

  it.effect("fails before anything is minted on a mistyped passphrase", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("wrong");
      const result = yield* Effect.result(
        prepareRobotGrant(fixture.buildApi({ cutoverAt: null })).pipe(
          Effect.provide(layers(fixture.file, true)),
        ),
      );

      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure.message).toContain("wrong passphrase");
        expect(result.failure.message).toContain("Nothing was created");
      }
    }),
  );

  it.effect("unlocks the credentials and env vaults with one passphrase prompt", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("pw");
      const session = yield* prepareRobotGrant(
        fixture.buildApi({ cutoverAt: "2026-01-01T00:00:00Z" }),
      ).pipe(Effect.provide(layers(fixture.file, true)));

      expect(session).toStrictEqual({ kind: "ready", orgId: "org-example", envCutOver: true });
      expect(mocks.promptPassword).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("leaves an env-vault failure other than a lock to the env grant", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("pw");
      const session = yield* prepareRobotGrant(
        fixture.buildApi({ cutoverAt: "2026-01-01T00:00:00Z", envWrapMissing: true }),
      ).pipe(Effect.provide(layers(fixture.file, true)));

      expect(session).toStrictEqual({ kind: "ready", orgId: "org-example", envCutOver: true });
    }),
  );

  it.effect("reports the grant unavailable when the org has no vault yet", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const plan = yield* prepareRobotGrant(fixture.buildApi({})).pipe(
        Effect.provide(layers(fixture.file, false)),
      );

      expect(plan.kind).toBe("unavailable");
    }),
  );

  it.effect(
    "reports the grant unavailable, without failing, when this device is no vault recipient",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        mocks.promptPassword.mockReturnValue("pw");
        const api = fixture.buildApi({ cutoverAt: null });
        const notRecipient = {
          ...api,
          orgVault: {
            ...api.orgVault,
            getWrap: () => Effect.fail(new NotFound({ message: "No wrap" })),
          },
        } as unknown as ApiClient;
        const plan = yield* prepareRobotGrant(notRecipient).pipe(
          Effect.provide(layers(fixture.file, true)),
        );

        expect(plan.kind).toBe("unavailable");
        if (plan.kind === "unavailable") {
          expect(plan.reason).toContain("isn't a vault recipient");
        }
      }),
  );
});

describe(grantRobotVault, () => {
  it.effect("wraps the vault key to the robot's machine key", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("pw");
      const captured: AddWrapPayload[] = [];
      const api = fixture.buildApi({
        cutoverAt: null,
        addWrap: (payload) => {
          captured.push(payload);
          return Effect.succeed({});
        },
      });
      yield* Effect.gen(function* () {
        const plan = yield* prepareRobotGrant(api);
        if (plan.kind !== "ready") {
          return yield* Effect.die("expected a grant session");
        }
        yield* grantRobotVault(api, plan, "key-robot");
      }).pipe(Effect.provide(layers(fixture.file, true)));

      expect(captured).toHaveLength(1);
      expect(captured[0]?.vaultVersion).toBe(3);
      expect(captured[0]?.wrap.userEncryptionKeyId).toBe("key-robot");
      const unwrapped = yield* Effect.promise(async () =>
        unwrapVaultKey({
          wrapped: fromBase64(captured[0]?.wrap.wrappedKey ?? "missing"),
          privateKey: fixture.robot.privateKey,
        }),
      );
      expect(unwrapped).toStrictEqual(fixture.vaultKey);
      expect(mocks.promptPassword).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("re-unlocks and retries once when the vault rotated underneath", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("pw");
      let attempts = 0;
      const api = fixture.buildApi({
        cutoverAt: null,
        addWrap: () => {
          attempts += 1;
          return attempts === 1
            ? Effect.fail(new Conflict({ message: "stale vault version" }))
            : Effect.succeed({});
        },
      });
      yield* grantRobotVault(
        api,
        { kind: "ready", orgId: "org-example", envCutOver: false },
        "key-robot",
      ).pipe(Effect.provide(layers(fixture.file, true)));

      expect(attempts).toBe(2);
    }),
  );

  it.effect("fails when the robot's key is not registered", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("pw");
      const result = yield* Effect.result(
        grantRobotVault(
          fixture.buildApi({ cutoverAt: null }),
          { kind: "ready", orgId: "org-example", envCutOver: false },
          "key-unknown",
        ).pipe(Effect.provide(layers(fixture.file, true))),
      );

      expect(Result.isFailure(result)).toBe(true);
    }),
  );
});

describe(unlockVaultSessions, () => {
  it.effect("unlocks the env vault too once env values have their own", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("pw");
      const env = yield* unlockVaultSessions(
        fixture.buildApi({ cutoverAt: "2026-01-01T00:00:00Z" }),
        { orgId: "org-example" },
      ).pipe(Effect.provide(layers(fixture.file, true)));

      expect(env).toStrictEqual({ kind: "unlocked" });
      expect(mocks.promptPassword).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("reports env as covered by the credentials vault before the cutover", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("pw");
      const env = yield* unlockVaultSessions(fixture.buildApi({ cutoverAt: null }), {
        orgId: "org-example",
      }).pipe(Effect.provide(layers(fixture.file, true)));

      expect(env).toStrictEqual({ kind: "shared" });
    }),
  );

  it.effect("keeps the credentials unlock when the env vault cannot be opened", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      mocks.promptPassword.mockReturnValue("pw");
      const env = yield* unlockVaultSessions(
        fixture.buildApi({ cutoverAt: "2026-01-01T00:00:00Z", envWrapMissing: true }),
        { orgId: "org-example" },
      ).pipe(Effect.provide(layers(fixture.file, true)));

      expect(env.kind).toBe("failed");
    }),
  );
});
