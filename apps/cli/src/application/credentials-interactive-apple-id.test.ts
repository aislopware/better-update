import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect, Layer } from "effect";
import { TestConsole } from "effect/testing";

import type { Context } from "effect";

import { quietServices } from "../lib/test-fake-tools";
import { AppleAuth } from "../services/apple-auth";
import { createApnsKeyViaAppleId, setupIosViaAppleId } from "./credentials-interactive-apple-id";

// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as GeneratorModule from "../lib/credentials-generator-apple";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as PromptsModule from "../lib/prompts";
import type { ApiClient } from "../services/api-client";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as CipherModule from "./credential-cipher";

const mocks = vi.hoisted(() => ({
  promptSelect: vi.fn<(message: string, options: readonly { value: string }[]) => string>(),
  promptConfirm: vi.fn<(message: string) => boolean>(),
  issue: vi.fn<(...args: unknown[]) => unknown>(),
}));

vi.mock(import("./credential-cipher"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    openVaultSessionInteractive: () => Effect.succeed({}),
  } as unknown as typeof CipherModule;
});

vi.mock(import("../lib/prompts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    promptSelect: (message: string, options: readonly { value: string }[]) =>
      Effect.sync(() => mocks.promptSelect(message, options)),
    promptConfirm: (message: string) => Effect.sync(() => mocks.promptConfirm(message)),
  } as unknown as typeof PromptsModule;
});

vi.mock(import("../lib/credentials-generator-apple"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    generateAndUploadDistributionCertificate: (...args: unknown[]) =>
      Effect.sync(() => mocks.issue(...args)),
    generateAndUploadProvisioningProfile: () => Effect.succeed({ id: "profile-1" }),
  } as unknown as typeof GeneratorModule;
});

const KEY = { id: "KEY1234567", name: "Example key", canRevoke: true };

/** A restored session: no prompt has run when the key creation starts. */
const appleAuth = Layer.succeed(AppleAuth, {
  ensureLoggedIn: () =>
    Effect.succeed({ username: "user@example.com", teamId: "TEAM123456", teamName: "Example" }),
  buildRequestContext: () => ({}),
} as unknown as Context.Service.Shape<typeof AppleAuth>);

describe(createApnsKeyViaAppleId, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.effect("prints nothing in --json mode when the team is at its key limit", () =>
    Effect.gen(function* () {
      vi.spyOn(AppleUtils.Keys, "createKeyAsync").mockRejectedValue(
        new Error("You have reached the maximum allowed number of team scoped Keys."),
      );
      vi.spyOn(AppleUtils.Keys, "getKeysAsync").mockResolvedValue([KEY] as never);
      vi.spyOn(AppleUtils.Keys, "getKeyInfoAsync").mockResolvedValue({
        ...KEY,
        services: [{ id: "U27F4V844T" }],
      } as never);
      const failure = yield* createApnsKeyViaAppleId({} as ApiClient, "Example").pipe(Effect.flip);
      expect(failure._tag).toBe("InteractiveProhibitedError");
      expect(yield* TestConsole.logLines).toStrictEqual([]);
    }).pipe(Effect.provide(Layer.mergeAll(quietServices, appleAuth))),
  );
});

describe(setupIosViaAppleId, () => {
  beforeEach(() => {
    mocks.promptConfirm.mockReturnValue(false);
    vi.spyOn(AppleUtils.ApiKey, "getAsync").mockResolvedValue([]);
  });

  const setup = (certificateTypes: readonly string[], profiles: readonly object[] = []) =>
    setupIosViaAppleId(
      {
        appleTeams: {
          list: () =>
            Effect.succeed({ items: [{ id: "team-1", appleTeamId: "TEAM123456", name: null }] }),
        },
        appleDistributionCertificates: {
          list: () =>
            Effect.succeed({
              items: certificateTypes.map((certificateType) => ({
                id: `cert-${certificateType}`,
                appleTeamId: "team-1",
                serialNumber: "0123456789AB",
                certificateType,
                validUntil: "2030-01-01T00:00:00Z",
              })),
            }),
        },
        appleProvisioningProfiles: { list: () => Effect.succeed({ items: profiles }) },
        iosBundleConfigurations: {
          list: () => Effect.succeed({ items: [] }),
          create: () => Effect.succeed({}),
        },
      } as unknown as ApiClient,
      { projectId: "project-1", bundleIdentifier: "com.example.app", distribution: "development" },
    ).pipe(Effect.provide(Layer.mergeAll(quietServices, appleAuth)));

  it.effect("issues a development certificate for a development build", () =>
    Effect.gen(function* () {
      mocks.issue.mockReturnValue({ id: "cert-new", appleTeamId: "team-1" });

      yield* setup([]);

      expect(mocks.promptSelect).not.toHaveBeenCalled();
      expect(mocks.promptConfirm).not.toHaveBeenCalledWith(
        "Generate a new development certificate?",
      );
      expect(mocks.issue).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ certificateType: "IOS_DEVELOPMENT" }),
      );
    }),
  );

  it.effect("asks before issuing when a stored distribution certificate may be the right one", () =>
    Effect.gen(function* () {
      mocks.issue.mockReturnValue({ id: "cert-new", appleTeamId: "team-1" });

      const declined = yield* setup(["IOS_DISTRIBUTION"]).pipe(Effect.flip);
      expect(declined.message).toContain("no development certificate available");
      expect(mocks.issue).not.toHaveBeenCalled();

      mocks.promptConfirm.mockReturnValueOnce(true);
      yield* setup(["IOS_DISTRIBUTION"]);
      expect(mocks.issue).toHaveBeenCalledTimes(1);
      expect(mocks.promptSelect).not.toHaveBeenCalled();
    }),
  );

  it.effect("offers a certificate that a stored development profile names", () =>
    Effect.gen(function* () {
      mocks.promptSelect.mockReturnValue("cert-IOS_DISTRIBUTION");

      yield* setup(
        ["IOS_DISTRIBUTION"],
        [{ appleDistributionCertificateId: "cert-IOS_DISTRIBUTION" }],
      );

      const [, options] = mocks.promptSelect.mock.calls[0]!;
      expect(options.map((option) => option.value)).toStrictEqual([
        "__generate__",
        "cert-IOS_DISTRIBUTION",
      ]);
      expect(mocks.issue).not.toHaveBeenCalled();
    }),
  );

  it.effect("offers only the stored development certificates", () =>
    Effect.gen(function* () {
      mocks.promptSelect.mockReturnValue("cert-IOS_DEVELOPMENT");

      yield* setup(["IOS_DISTRIBUTION", "IOS_DEVELOPMENT", "DEVELOPER_ID_APPLICATION"]);

      const [, options] = mocks.promptSelect.mock.calls[0]!;
      expect(options.map((option) => option.value)).toStrictEqual([
        "__generate__",
        "cert-IOS_DEVELOPMENT",
      ]);
    }),
  );
});
