import { randomUUID } from "node:crypto";

import {
  generateDek,
  generateIdentity,
  generateVaultKey,
  sealCredential,
  SCHEMA_VERSION,
  wrapDek,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { toBase64 } from "@better-update/encoding";
import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Data, Effect, Exit, Layer } from "effect";
import { TestConsole } from "effect/testing";

import type { Identity } from "@better-update/credentials-crypto";

import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { pullEnvVars, pullEnvVarsForCommand, uploadEnvVars } from "./env-exporter";
import { AuthRequiredError, EnvExportError, PartialCompletionError } from "./exit-codes";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { makeOutputModeLayer } from "./output-mode";
import { failureError } from "./test-utils";

import type { ApiClient } from "../services/api-client";
import type { SealedEnvVar } from "./env-exporter";

class TestApiError extends Data.TaggedError("TestApiError")<{ message: string }> {}

const ORG_ID = "org-1";
const VAULT_VERSION = 1;

interface TestVault {
  readonly identity: Identity;
  readonly vaultKey: Uint8Array;
  readonly wrappedVaultKey: string;
}

const makeTestVault = Effect.gen(function* () {
  const identity = yield* Effect.promise(async () => generateIdentity());
  const vaultKey = generateVaultKey();
  const wrappedVaultKey = toBase64(
    yield* Effect.promise(async () => wrapVaultKey({ vaultKey, recipient: identity.publicKey })),
  );
  return { identity, vaultKey, wrappedVaultKey } satisfies TestVault;
});

/** Seal an env var value the way the CLI does, returning the export-item envelope. */
const sealEnvVar = (
  vault: TestVault,
  args: {
    readonly key: string;
    readonly environment: "development" | "preview" | "production";
    readonly visibility: "plaintext" | "sensitive";
    readonly value: string;
  },
): SealedEnvVar => {
  const id = randomUUID();
  const dek = generateDek();
  const ciphertext = toBase64(
    sealCredential({
      dek,
      payload: {
        schemaVersion: SCHEMA_VERSION,
        orgId: ORG_ID,
        credentialId: id,
        credentialType: "envVarValue",
        metadata: { key: args.key, environment: args.environment },
        secret: { value: args.value },
      },
    }),
  );
  const wrappedDek = toBase64(
    wrapDek({
      dek,
      vaultKey: vault.vaultKey,
      binding: {
        orgId: ORG_ID,
        credentialId: id,
        vaultVersion: VAULT_VERSION,
        vaultKind: "credentials",
      },
    }),
  );
  return {
    key: args.key,
    environment: args.environment,
    visibility: args.visibility,
    id,
    ciphertext,
    wrappedDek,
    vaultVersion: VAULT_VERSION,
  };
};

const buildApi = (
  vault: TestVault,
  exportFn: (args: {
    query: { projectId: string; environment: string };
  }) => Effect.Effect<{ environment: string; items: readonly SealedEnvVar[] }, unknown>,
): ApiClient =>
  ({
    me: { get: () => Effect.succeed({ activeOrganization: { id: ORG_ID } }) },
    userEncryptionKeys: {
      list: () =>
        Effect.succeed({
          items: [
            {
              id: "key-1",
              publicKey: vault.identity.publicKey,
              fingerprint: vault.identity.fingerprint,
              kind: "device",
              label: "ci",
            },
          ],
        }),
    },
    orgVault: {
      // Not cut over → env stays in the credentials vault (the pre-split path).
      get: () => Effect.succeed({ envVaultCutoverAt: null }),
      getWrap: () =>
        Effect.succeed({ vaultVersion: VAULT_VERSION, wrappedKey: vault.wrappedVaultKey }),
    },
    "env-vars": { export: exportFn },
  }) as unknown as ApiClient;

/** CliRuntime that surfaces the env identity so the vault unlocks without a passphrase. */
const vaultLayer = (privateKey: string, { json = true }: { json?: boolean } = {}) =>
  Layer.mergeAll(
    NodeFileSystem.layer,
    makeInteractiveModeLayer(false),
    makeOutputModeLayer(json),
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: "linux",
      cwd: Effect.succeed("/"),
      getEnv: (name: string) =>
        Effect.succeed(name === "BETTER_UPDATE_IDENTITY" ? privateKey : undefined),
      homeDirectory: Effect.succeed("/"),
      userName: Effect.succeed("test"),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: () => Effect.void,
    }),
    DeviceUnlockMemoLive,
    Layer.succeed(IdentityStore, {
      load: Effect.sync(() => null),
      save: () => Effect.void,
      clear: Effect.void,
    }),
  );

describe(pullEnvVars, () => {
  it.effect("decrypts sealed items into a Record<string,string>", () =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const items = [
        sealEnvVar(vault, {
          key: "API_URL",
          environment: "production",
          visibility: "plaintext",
          value: "https://api.example.com",
        }),
        sealEnvVar(vault, {
          key: "SECRET",
          environment: "production",
          visibility: "sensitive",
          value: "xyz",
        }),
      ];
      const api = buildApi(vault, () => Effect.succeed({ environment: "production", items }));
      const result = yield* pullEnvVars(api, { projectId: "p_1", environment: "production" }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );
      expect(result).toStrictEqual({ API_URL: "https://api.example.com", SECRET: "xyz" });
    }),
  );

  it.effect("returns an empty object (no vault unlock) when there are no items", () =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const api = buildApi(vault, () => Effect.succeed({ environment: "development", items: [] }));
      const result = yield* pullEnvVars(api, { projectId: "p_1", environment: "development" }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );
      expect(result).toStrictEqual({});
    }),
  );

  it.effect("wraps API errors as EnvExportError", () =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const api = buildApi(vault, () => Effect.fail(new TestApiError({ message: "boom" })));
      const exit = yield* pullEnvVars(api, { projectId: "p_1", environment: "production" }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)).toBeInstanceOf(EnvExportError);
      }
    }),
  );

  it.effect("lets a refused login through, so the command can offer a new one", () =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const refused = new AuthRequiredError({ message: "Your login is no longer valid." });
      const api = buildApi(vault, () => Effect.fail(refused));
      const error = yield* pullEnvVars(api, { projectId: "p_1", environment: "production" }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
        Effect.flip,
      );
      expect(error).toBe(refused);
    }),
  );

  it("lists the loaded variable names in human mode (names only, never values)", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((value: unknown) => {
      lines.push(String(value));
    });
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const vault = yield* makeTestVault;
          const items = [
            sealEnvVar(vault, {
              key: "API_URL",
              environment: "production",
              visibility: "plaintext",
              value: "https://api.example.com",
            }),
            sealEnvVar(vault, {
              key: "SECRET",
              environment: "production",
              visibility: "sensitive",
              value: "xyz",
            }),
          ];
          const api = buildApi(vault, () => Effect.succeed({ environment: "production", items }));
          yield* pullEnvVars(api, { projectId: "p_1", environment: "production" }).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                vaultLayer(vault.identity.privateKey, { json: false }),
              ),
            ),
          );
        }),
      );
    } finally {
      spy.mockRestore();
    }
    expect(lines).toContain(
      'Environment variables loaded from the "production" environment: API_URL, SECRET',
    );
    expect(lines.join("\n")).not.toContain("xyz");
  });

  it("reports when the environment has no variables in human mode", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((value: unknown) => {
      lines.push(String(value));
    });
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const vault = yield* makeTestVault;
          const api = buildApi(vault, () =>
            Effect.succeed({ environment: "development", items: [] }),
          );
          yield* pullEnvVars(api, { projectId: "p_1", environment: "development" }).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                vaultLayer(vault.identity.privateKey, { json: false }),
              ),
            ),
          );
        }),
      );
    } finally {
      spy.mockRestore();
    }
    expect(lines).toContain('No environment variables found for the "development" environment.');
  });

  it.effect("rejects a malformed environment name", () =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const api = buildApi(vault, () => Effect.succeed({ environment: "production", items: [] }));
      // The CLI only format-checks; the server is the source of truth for which
      // environments exist. A name that breaks the format (uppercase + space) is
      // still rejected locally.
      const exit = yield* pullEnvVars(api, { projectId: "p_1", environment: "Bad Env" }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});

describe(pullEnvVarsForCommand, () => {
  it.effect("names the loaded variables on stderr, as stdout is the command's own", () =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const items = [
        sealEnvVar(vault, {
          key: "SECRET",
          environment: "production",
          visibility: "sensitive",
          value: "xyz",
        }),
      ];
      const api = buildApi(vault, () => Effect.succeed({ environment: "production", items }));
      const result = yield* pullEnvVarsForCommand(api, {
        projectId: "p_1",
        environment: "production",
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            vaultLayer(vault.identity.privateKey, { json: false }),
          ),
        ),
      );
      expect(result).toStrictEqual({ SECRET: "xyz" });
      expect(yield* TestConsole.logLines).toStrictEqual([]);
      expect(yield* TestConsole.errorLines).toStrictEqual([
        'Environment variables loaded from the "production" environment: SECRET',
      ]);
    }),
  );

  it.effect("goes on without the variables when they cannot be loaded, and says why", () =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const api = buildApi(vault, () =>
        Effect.fail(new AuthRequiredError({ message: "Your login is no longer valid." })),
      );
      const result = yield* pullEnvVarsForCommand(api, {
        projectId: "p_1",
        environment: "production",
      }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );
      expect(result).toStrictEqual({});
      expect(yield* TestConsole.logLines).toStrictEqual([]);
      expect(yield* TestConsole.errorLines).toStrictEqual([
        'Warning: running without the "production" environment variables: Your login is no longer valid.',
      ]);
    }),
  );
});

describe(uploadEnvVars, () => {
  interface SentEntry {
    readonly key: string;
    readonly environment: string;
  }

  /** Accepts `accepted` requests, then refuses, and records the entries of each. */
  const uploadTo = (
    entries: readonly { readonly key: string; readonly value: string }[],
    { accepted = Infinity }: { readonly accepted?: number } = {},
  ) =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const requests: (readonly SentEntry[])[] = [];
      const base = buildApi(vault, () => Effect.die("not used"));
      const api = {
        ...base,
        "env-vars": {
          bulkImport: ({ payload }: { payload: { entries: readonly SentEntry[] } }) =>
            Effect.suspend(() => {
              if (requests.length >= accepted) {
                return Effect.fail(new TestApiError({ message: "boom" }));
              }
              requests.push(payload.entries);
              return Effect.succeed({
                created: payload.entries.length - 1,
                updated: 1,
                skipped: 0,
              });
            }),
        },
      } as unknown as ApiClient;
      const exit = yield* uploadEnvVars(api, {
        scope: "project",
        projectId: "p_1",
        environments: ["development", "production"],
        entries: entries.map((entry) => ({ ...entry, visibility: "plaintext" as const })),
      }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
        Effect.exit,
      );
      return { exit, requests };
    });

  const manyEntries = Array.from({ length: 160 }, (_, index) => ({
    key: `KEY_${String(index)}`,
    value: "example",
  }));

  it.effect("splits an import that is over the limit of one request", () =>
    Effect.gen(function* () {
      const { exit, requests } = yield* uploadTo(manyEntries);
      expect(requests.map((entries) => entries.length)).toStrictEqual([300, 20]);
      expect(exit).toStrictEqual(Exit.succeed({ created: 318, updated: 2, skipped: 0 }));
    }),
  );

  it.effect("sends a repeated key once and counts the other as skipped", () =>
    Effect.gen(function* () {
      const { exit, requests } = yield* uploadTo([...manyEntries, { key: "KEY_0", value: "last" }]);
      expect(requests.flat()).toHaveLength(320);
      expect(exit).toStrictEqual(Exit.succeed({ created: 318, updated: 2, skipped: 2 }));
    }),
  );

  it.effect("says how much was saved when a later request fails", () =>
    Effect.gen(function* () {
      const { exit } = yield* uploadTo(manyEntries, { accepted: 1 });
      const error = failureError(exit);
      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error).toMatchObject({
        failure: { _tag: "TestApiError" },
        data: { saved: 300, total: 320 },
        detail: expect.stringContaining("300 of 320 values were saved."),
      });
    }),
  );

  it.effect("passes the failure of the first request through", () =>
    Effect.gen(function* () {
      const { exit } = yield* uploadTo(manyEntries, { accepted: 0 });
      expect(failureError(exit)).toBeInstanceOf(TestApiError);
    }),
  );
});
