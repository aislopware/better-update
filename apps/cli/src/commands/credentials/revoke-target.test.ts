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
import { revokeCommand } from "./revoke";

// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as ApnsModule from "../../lib/credentials-generator-apns";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as RevokeModule from "../../lib/credentials-generator-apple-revoke";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as AscKeyModule from "../../lib/credentials-generator-asc-key";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as PromptsModule from "../../lib/prompts";
import type { ApiClient } from "../../services/api-client";

// Which stored credential is destroyed on Apple: only the one named or picked.

const mocks = vi.hoisted(() => ({
  promptConfirm: vi.fn<(message: string, options: { initialValue: boolean }) => boolean>(),
  promptSelect: vi.fn<(message: string, options: readonly { value: string }[]) => string>(),
  revokePushKey: vi.fn<(input: unknown) => unknown>(),
  revokeAscKey: vi.fn<(input: unknown) => unknown>(),
  revokeCertificate: vi.fn<(input: unknown) => unknown>(),
}));

vi.mock(import("../../lib/prompts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    promptConfirm: (message: string, options: { initialValue: boolean }) =>
      Effect.sync(() => mocks.promptConfirm(message, options)),
    promptSelect: (message: string, options: readonly { value: string }[]) =>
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

const TEAM = "00000000-0000-4000-8000-00000000000a";

const api = {
  appleTeams: {
    list: () =>
      Effect.succeed({ items: [{ id: TEAM, appleTeamId: "AAAAAAAAAA", name: "Team A" }] }),
  },
  applePushKeys: {
    list: () =>
      Effect.succeed({
        items: ["1", "2"].map((digit) => ({
          id: `push-${digit}`,
          keyId: `PUSHKEY00${digit}`,
          appleTeamId: TEAM,
          createdAt: "2026-01-01T00:00:00Z",
        })),
      }),
  },
  ascApiKeys: {
    list: () =>
      Effect.succeed({
        items: ["1", "2"].map((digit) => ({
          id: `asc-${digit}`,
          name: `asc-${digit}`,
          keyId: `ASCKEY000${digit}`,
          appleTeamId: TEAM,
        })),
      }),
  },
  appleDistributionCertificates: {
    list: () => Effect.succeed({ items: [{ id: "cert-1", appleTeamId: TEAM }] }),
  },
} as unknown as ApiClient;

const run = (...args: readonly string[]) =>
  Command.runWith(revokeCommand, { version: "0.0.0" })(args).pipe(
    Effect.provide(
      Layer.mergeAll(
        quietServices,
        FetchHttpClient.layer,
        Layer.succeed(ApiClientService, {
          get: Effect.succeed(api),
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

const REVOKED = { localId: "x", keyId: "x", serialNumber: "x", revokedOnApple: true };

beforeEach(() => {
  mocks.revokePushKey.mockReturnValue(REVOKED);
  mocks.revokeAscKey.mockReturnValue(REVOKED);
  mocks.revokeCertificate.mockReturnValue(REVOKED);
});

afterEach(() => {
  process.exitCode = 0;
});

describe("which credential `credentials revoke` destroys", () => {
  it.effect("the one --id names, not the first of several", () =>
    Effect.gen(function* () {
      yield* run("push-key", "--id", "push-2");
      yield* run("asc-key", "--id", "asc-2");

      expect(mocks.promptSelect).not.toHaveBeenCalled();
      expect(mocks.revokePushKey.mock.calls).toStrictEqual([
        [expect.objectContaining({ pushKeyId: "push-2", keyId: "PUSHKEY002", keepLocal: false })],
      ]);
      expect(mocks.revokeAscKey.mock.calls).toStrictEqual([
        [expect.objectContaining({ ascApiKeyId: "asc-2", keepLocal: false })],
      ]);
    }),
  );

  it.effect("the picked one, once confirmed, when --id is missing or empty", () =>
    Effect.gen(function* () {
      mocks.promptSelect.mockReturnValue("push-2");
      mocks.promptConfirm.mockReturnValue(true);

      yield* run("push-key");
      yield* run("push-key", "--id", "");

      expect(mocks.promptSelect).toHaveBeenCalledTimes(2);
      expect(mocks.promptSelect.mock.calls[0]?.[1].map(({ value }) => value)).toStrictEqual([
        "push-1",
        "push-2",
      ]);
      expect(mocks.promptConfirm).toHaveBeenCalledTimes(2);
      expect(mocks.promptConfirm).toHaveBeenLastCalledWith(
        expect.stringMatching(/PUSHKEY002.*and delete the stored copy/u),
        { initialValue: false },
      );
      expect(mocks.revokePushKey).toHaveBeenCalledTimes(2);
      expect(mocks.revokePushKey).toHaveBeenLastCalledWith(
        expect.objectContaining({ pushKeyId: "push-2" }),
      );
    }),
  );

  it.effect("nothing for an unknown --id", () =>
    Effect.gen(function* () {
      yield* run("push-key", "--id", "push-9");
      expect(process.exitCode).toBe(2);
      yield* run("distribution-certificate", "--id", "cert-9");
      expect(process.exitCode).toBe(2);

      expect(mocks.revokePushKey).not.toHaveBeenCalled();
      expect(mocks.revokeCertificate).not.toHaveBeenCalled();
    }),
  );

  it.effect("--keep-local reaches the revocation and the question", () =>
    Effect.gen(function* () {
      mocks.promptSelect.mockReturnValue("push-1");
      mocks.promptConfirm.mockReturnValue(true);

      yield* run("push-key", "--keep-local");

      expect(mocks.promptConfirm.mock.calls[0]?.[0]).not.toContain("delete the stored copy");
      expect(mocks.revokePushKey).toHaveBeenCalledWith(
        expect.objectContaining({ keepLocal: true }),
      );
    }),
  );

  it.effect("--asc-key-id is the key Apple is called with", () =>
    Effect.gen(function* () {
      yield* run("distribution-certificate", "--id", "cert-1", "--asc-key-id", "asc-2");

      expect(mocks.revokeCertificate).toHaveBeenCalledWith(
        expect.objectContaining({ ascApiKeyId: "asc-2", distributionCertificateId: "cert-1" }),
      );
    }),
  );
});
