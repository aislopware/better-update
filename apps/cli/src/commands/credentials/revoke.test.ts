import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import type { Context } from "effect";

import { quietServices } from "../../lib/test-fake-tools";
import { ApiClientService } from "../../services/api-client";
import { AppleAuth } from "../../services/apple-auth";
import { AuthStore } from "../../services/auth-store";
import { ConfigStore } from "../../services/config-store";
import { pushKeyCommand as generatePushKeyCommand } from "./generate-push-key";
import { revokeCommand } from "./revoke";

// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as ApnsModule from "../../lib/credentials-generator-apns";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as RevokeModule from "../../lib/credentials-generator-apple-revoke";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as AscKeyModule from "../../lib/credentials-generator-asc-key";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as ManagerModule from "../../lib/credentials-manager";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as PromptsModule from "../../lib/prompts";
import type { ApiClient } from "../../services/api-client";

const mocks = vi.hoisted(() => ({
  promptConfirm: vi.fn<(message: string) => boolean>(),
  promptSelect:
    vi.fn<(message: string, options: readonly { value: string; label: string }[]) => string>(),
  revokePushKey: vi.fn<(...args: unknown[]) => unknown>(),
  revokeAscKey: vi.fn<(...args: unknown[]) => unknown>(),
  revokeCertificate: vi.fn<(...args: unknown[]) => unknown>(),
  uploadCredential: vi.fn<(...args: unknown[]) => unknown>(),
}));

vi.mock(import("../../lib/prompts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    promptConfirm: (message: string) => Effect.sync(() => mocks.promptConfirm(message)),
    promptSelect: (message: string, options: readonly { value: string; label: string }[]) =>
      Effect.sync(() => mocks.promptSelect(message, options)),
  } as unknown as typeof PromptsModule;
});

vi.mock(import("../../lib/credentials-generator-apns"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    revokeLocalApnsKey: (_api: unknown, input: unknown) =>
      Effect.sync(() => mocks.revokePushKey(input)),
  } as unknown as typeof ApnsModule;
});

vi.mock(import("../../lib/credentials-generator-asc-key"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    revokeLocalAscApiKey: (_api: unknown, input: unknown) =>
      Effect.sync(() => mocks.revokeAscKey(input)),
  } as unknown as typeof AscKeyModule;
});

vi.mock(import("../../lib/credentials-generator-apple-revoke"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    revokeLocalDistributionCertificate: (_api: unknown, input: unknown) =>
      Effect.sync(() => mocks.revokeCertificate(input)),
  } as unknown as typeof RevokeModule;
});

vi.mock(import("../../lib/credentials-manager"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    uploadCredential: (_api: unknown, input: unknown) =>
      Effect.sync(() => mocks.uploadCredential(input)),
  } as unknown as typeof ManagerModule;
});

const TEAM_A = "00000000-0000-4000-8000-00000000000a";
const TEAM_B = "00000000-0000-4000-8000-00000000000b";

const ascKey = (id: string, appleTeamId: string | null) => ({
  id,
  name: id,
  keyId: "KEY1234567",
  appleTeamId,
});

const makeApi = (ascKeys: readonly object[]) =>
  ({
    appleTeams: {
      list: () =>
        Effect.succeed({
          items: [
            { id: TEAM_A, appleTeamId: "AAAAAAAAAA", name: "Team A" },
            { id: TEAM_B, appleTeamId: "BBBBBBBBBB", name: "Team B" },
          ],
        }),
    },
    ascApiKeys: { list: () => Effect.succeed({ items: ascKeys }) },
    applePushKeys: {
      list: () =>
        Effect.succeed({
          items: [
            {
              id: "push-1",
              keyId: "PUSHKEY123",
              appleTeamId: TEAM_A,
              createdAt: "2026-01-01T00:00:00Z",
            },
          ],
        }),
    },
    appleDistributionCertificates: {
      list: () => Effect.succeed({ items: [{ id: "cert-b", appleTeamId: TEAM_B }] }),
    },
  }) as unknown as ApiClient;

const REVOKED = { localId: "x", keyId: "x", serialNumber: "x", revokedOnApple: true };

const credentialsCommand = Command.make("credentials").pipe(
  Command.withSubcommands([revokeCommand, generatePushKeyCommand]),
);

const run = (args: readonly string[], ascKeys: readonly object[] = []) =>
  Command.runWith(credentialsCommand, { version: "0.0.0" })(args).pipe(
    Effect.provide(
      Layer.mergeAll(
        quietServices,
        FetchHttpClient.layer,
        Layer.succeed(ApiClientService, {
          get: Effect.succeed(makeApi(ascKeys)),
        } as unknown as Context.Service.Shape<typeof ApiClientService>),
        Layer.succeed(AppleAuth, {
          ensureLoggedIn: () => Effect.succeed({ teamId: "AAAAAAAAAA" }),
          buildRequestContext: () => ({}),
        } as unknown as Context.Service.Shape<typeof AppleAuth>),
        Layer.succeed(AuthStore, {} as unknown as Context.Service.Shape<typeof AuthStore>),
        Layer.succeed(ConfigStore, {} as unknown as Context.Service.Shape<typeof ConfigStore>),
      ),
    ),
  );

beforeEach(() => {
  mocks.revokePushKey.mockReturnValue(REVOKED);
  mocks.revokeAscKey.mockReturnValue(REVOKED);
  mocks.revokeCertificate.mockReturnValue(REVOKED);
  mocks.uploadCredential.mockReturnValue({ id: "push-new", name: "x" });
});

afterEach(() => {
  process.exitCode = 0;
});

describe("credentials revoke push-key / asc-key", () => {
  it.effect("asks before revoking the only stored key when --id is omitted", () =>
    Effect.gen(function* () {
      mocks.promptConfirm.mockReturnValue(false);

      yield* run(["revoke", "push-key"]);
      yield* run(["revoke", "asc-key"], [ascKey("asc-a", TEAM_A)]);

      expect(mocks.promptConfirm).toHaveBeenCalledTimes(2);
      expect(mocks.promptConfirm.mock.calls[0]![0]).toContain("PUSHKEY123 (team Team A");
      expect(mocks.revokePushKey).not.toHaveBeenCalled();
      expect(mocks.revokeAscKey).not.toHaveBeenCalled();
    }),
  );

  it.effect("takes --id as the answer", () =>
    Effect.gen(function* () {
      yield* run(["revoke", "push-key", "--id", "push-1"]);

      expect(mocks.promptConfirm).not.toHaveBeenCalled();
      expect(mocks.revokePushKey).toHaveBeenCalledWith(
        expect.objectContaining({ pushKeyId: "push-1", keyId: "PUSHKEY123" }),
      );
    }),
  );
});

describe("credentials revoke distribution-certificate", () => {
  const revoke = (ascKeys: readonly object[]) =>
    run(["revoke", "distribution-certificate", "--id", "cert-b"], ascKeys);

  it.effect("uses the key of the certificate's team, not just any key", () =>
    Effect.gen(function* () {
      yield* revoke([ascKey("asc-a", TEAM_A), ascKey("asc-b", TEAM_B)]);

      expect(mocks.promptSelect).not.toHaveBeenCalled();
      expect(mocks.revokeCertificate).toHaveBeenCalledWith(
        expect.objectContaining({ ascApiKeyId: "asc-b" }),
      );
    }),
  );

  it.effect("stops when the only key belongs to another team", () =>
    Effect.gen(function* () {
      yield* revoke([ascKey("asc-a", TEAM_A)]);

      expect(mocks.revokeCertificate).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(5);
    }),
  );

  it.effect("lets the user choose a key without a team, never taking it silently", () =>
    Effect.gen(function* () {
      mocks.promptSelect.mockReturnValue("asc-none");

      yield* revoke([ascKey("asc-a", TEAM_A), ascKey("asc-none", null)]);

      expect(mocks.promptSelect.mock.calls[0]![1].map((option) => option.value)).toStrictEqual([
        "asc-none",
      ]);
      expect(mocks.revokeCertificate).toHaveBeenCalledWith(
        expect.objectContaining({ ascApiKeyId: "asc-none" }),
      );
    }),
  );
});

describe("credentials generate push-key --asc-key-id", () => {
  const generate = (ascKeyId: string) =>
    run(
      ["push-key", "--p8", "key.p8", "--key-id", "PUSHKEY123", "--asc-key-id", ascKeyId],
      [ascKey("asc-b", TEAM_B)],
    );

  it.effect("derives Apple's 10-character Team ID from the key", () =>
    Effect.gen(function* () {
      yield* generate("asc-b");

      expect(mocks.uploadCredential).toHaveBeenCalledWith(
        expect.objectContaining({ appleTeamIdentifier: "BBBBBBBBBB" }),
      );
    }),
  );

  it.effect("fails on a key that is not stored", () =>
    Effect.gen(function* () {
      yield* generate("asc-missing");

      expect(mocks.uploadCredential).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(2);
    }),
  );
});
