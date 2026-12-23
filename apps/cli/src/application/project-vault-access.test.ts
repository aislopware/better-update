import { it } from "@effect/vitest";
import { Effect, Result } from "effect";

import {
  readProjectVaultAccess,
  remainingRotations,
  vaultAccessWarning,
} from "./project-vault-access";

import type { ApiClient } from "../services/api-client";
// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as VaultRotationModule from "./vault-rotation";

vi.mock(import("./vault-rotation"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    currentVaultHolders: () =>
      Effect.succeed({ credentials: [{ id: "k-credentials" }], env: [{ id: "k-env" }] }),
  } as unknown as typeof VaultRotationModule;
});

const ROTATE = "better-update credentials access rotate";
const ROTATE_ENV = "better-update credentials env-vault rotate";

const apiWith = (options: {
  readonly keys?: readonly (string | null)[];
  readonly pending?: readonly [credentials: boolean, env: boolean];
}) =>
  ({
    "robot-accounts": {
      list: () =>
        options.keys === undefined
          ? Effect.fail({ _tag: "Forbidden", message: "no" })
          : Effect.succeed({
              items: options.keys.map((userEncryptionKeyId) => ({ userEncryptionKeyId })),
            }),
    },
    orgVault: {
      get: () =>
        options.pending === undefined
          ? Effect.fail({ _tag: "InternalError", message: "down" })
          : Effect.succeed({
              rotationPending: options.pending[0],
              envRotationPending: options.pending[1],
            }),
    },
  }) as unknown as ApiClient;

describe(readProjectVaultAccess, () => {
  it.effect.each([
    { keys: [], credentials: false, env: false },
    { keys: [null, "k-other"], credentials: false, env: false },
    { keys: ["k-other", "k-credentials"], credentials: true, env: false },
    { keys: ["k-env", "k-other"], credentials: false, env: true },
  ])("finds what the robots $keys can open", ({ keys, credentials, env }) =>
    Effect.gen(function* () {
      const access = yield* readProjectVaultAccess(apiWith({ keys }), "p");
      expect(Result.getOrThrow(access)).toStrictEqual({ credentials, env });
      expect(vaultAccessWarning(access) === "").toBe(!credentials && !env);
    }),
  );

  it.effect("a failed read still warns, and names both rotations when the server cannot say", () =>
    Effect.gen(function* () {
      const access = yield* readProjectVaultAccess(apiWith({}), "p");
      expect(vaultAccessWarning(access)).toContain("If a CI robot");
      expect(yield* remainingRotations(apiWith({}), access)).toStrictEqual([ROTATE, ROTATE_ENV]);
    }),
  );
});

describe(remainingRotations, () => {
  it.effect.each([
    { held: "k-credentials", pending: [true, false], commands: [ROTATE] },
    { held: "k-env", pending: [false, true], commands: [ROTATE_ENV] },
    { held: "k-env", pending: [true, true], commands: [ROTATE, ROTATE_ENV] },
    { held: "k-env", pending: [false, false], commands: [] },
    { held: "k-other", pending: [true, true], commands: [] },
  ] as const)("$held with $pending", ({ held, pending, commands }) =>
    Effect.gen(function* () {
      const api = apiWith({ keys: [held], pending });
      const access = yield* readProjectVaultAccess(api, "p");
      expect(yield* remainingRotations(api, access)).toStrictEqual(commands);
    }),
  );
});
