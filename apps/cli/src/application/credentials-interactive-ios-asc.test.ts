import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestConsole } from "effect/testing";

import type { Context } from "effect";

import { makeOutputModeLayer } from "../lib/output-mode";
import { quietServices } from "../lib/test-fake-tools";
import { AppleAuth } from "../services/apple-auth";
import {
  pickIosCertificate,
  resolveIosProfileId,
  setupIosViaAscKey,
} from "./credentials-interactive-ios-asc";
import { rebindIosBundle, showIosBinding } from "./credentials-rebind";

// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as GeneratorModule from "../lib/credentials-generator-apple";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as PromptsModule from "../lib/prompts";
import type { ApiClient } from "../services/api-client";
import type { IosSetupContext, IosSetupInput } from "./credentials-interactive-ios-asc";

interface Option {
  readonly value: string;
  readonly label: string;
}

const mocks = vi.hoisted(() => ({
  promptSelect: vi.fn<(message: string, options: readonly Option[]) => string>(),
  promptConfirm: vi.fn<(message: string, options: { initialValue: boolean }) => boolean>(),
  issueCertificate: vi.fn<(...args: unknown[]) => unknown>(),
  createProfile: vi.fn<(...args: unknown[]) => unknown>(),
}));

vi.mock(import("../lib/prompts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    promptSelect: (message: string, options: readonly Option[]) =>
      Effect.sync(() => mocks.promptSelect(message, options)),
    promptConfirm: (message: string, options: { initialValue: boolean }) =>
      Effect.sync(() => mocks.promptConfirm(message, options)),
  } as unknown as typeof PromptsModule;
});

vi.mock(import("../lib/credentials-generator-apple"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    ascKeyRequestContext: () => Effect.succeed({}),
    generateAndUploadDistributionCertificate: (...args: unknown[]) =>
      Effect.sync(() => mocks.issueCertificate(...args)),
    generateAndUploadProvisioningProfile: (...args: unknown[]) =>
      Effect.sync(() => mocks.createProfile(...args)),
  } as unknown as typeof GeneratorModule;
});

const certificate = (id: string, certificateType: string, appleTeamId = "team-a") => ({
  id,
  certificateType,
  appleTeamId,
  serialNumber: `SERIAL${id}`,
  validUntil: "2030-01-01T00:00:00Z",
});

const profile = (id: string, overrides: object = {}) => ({
  id,
  profileName: id,
  developerPortalIdentifier: null,
  bundleIdentifier: "com.example.app",
  distributionType: "APP_STORE",
  appleTeamId: "team-a",
  appleDistributionCertificateId: "cert-1",
  validUntil: "2999-01-01T00:00:00Z",
  ...overrides,
});

const makeApi = (stored: {
  readonly certificates?: readonly object[];
  readonly profiles?: readonly object[];
}) => {
  const updates: unknown[] = [];
  const queries: unknown[] = [];
  const api = {
    appleDistributionCertificates: {
      list: () => Effect.succeed({ items: stored.certificates ?? [] }),
    },
    appleProvisioningProfiles: {
      list: ({ query }: { query: unknown }) =>
        Effect.sync(() => {
          queries.push(query);
          return { items: stored.profiles ?? [] };
        }),
    },
    appleTeams: {
      list: () =>
        Effect.succeed({
          items: [
            { id: "team-a", appleTeamId: "AAAAAAAAAA", name: "Team A" },
            { id: "team-b", appleTeamId: "BBBBBBBBBB", name: "Team B" },
          ],
        }),
    },
    ascApiKeys: {
      list: () =>
        Effect.succeed({
          items: [
            { id: "asc-a", name: "Key A", keyId: "KEYAAAAAAA", appleTeamId: "team-a" },
            { id: "asc-b", name: "Key B", keyId: "KEYBBBBBBB", appleTeamId: "team-b" },
          ],
        }),
    },
    applePushKeys: { list: () => Effect.succeed({ items: [] }) },
    iosBundleConfigurations: {
      list: () =>
        Effect.succeed({
          items: [
            {
              id: "config-1",
              bundleIdentifier: "com.example.app",
              distributionType: "APP_STORE",
              appleTeamId: "team-a",
              appleDistributionCertificateId: "cert-1",
              appleProvisioningProfileId: null,
              ascApiKeyId: null,
              applePushKeyId: null,
            },
          ],
        }),
      create: () => Effect.succeed({}),
      update: (args: unknown) =>
        Effect.sync(() => {
          updates.push(args);
          return {};
        }),
    },
  } as unknown as ApiClient;
  return { api, updates, queries };
};

const input: IosSetupInput = {
  projectId: "project-1",
  bundleIdentifier: "com.example.app",
  distribution: "app-store",
};

const setupContext: IosSetupContext = {
  certId: "cert-1",
  cert: { appleTeamId: "team-a" },
  ascKeyId: "asc-a",
  distributionType: "APP_STORE",
};

const services = Layer.mergeAll(
  quietServices,
  Layer.succeed(AppleAuth, "unused" as unknown as Context.Service.Shape<typeof AppleAuth>),
);

const humanServices = Layer.merge(services, makeOutputModeLayer(false));

const offered = (call: number) =>
  mocks.promptSelect.mock.calls[call]![1].map((option) => option.value);

beforeEach(() => {
  mocks.createProfile.mockReturnValue({ id: "profile-new" });
  mocks.promptConfirm.mockReturnValue(true);
});

describe(setupIosViaAscKey, () => {
  it.effect("issues a development certificate for a development build", () =>
    Effect.gen(function* () {
      const certificates = [certificate("dist", "IOS_DISTRIBUTION")];
      const { api } = makeApi({ certificates });
      mocks.promptSelect
        .mockReturnValueOnce("generate")
        .mockReturnValueOnce("asc-a")
        .mockReturnValueOnce("asc-a");
      mocks.issueCertificate.mockImplementation(() => {
        certificates.push(certificate("dev", "IOS_DEVELOPMENT"));
        return { id: "dev" };
      });

      yield* setupIosViaAscKey(api, { ...input, distribution: "development" });

      expect(mocks.issueCertificate).toHaveBeenCalledWith(
        api,
        expect.objectContaining({ certificateType: "IOS_DEVELOPMENT" }),
      );
      expect(mocks.createProfile).toHaveBeenCalledWith(
        api,
        expect.objectContaining({ distributionCertificateId: "dev" }),
      );
    }).pipe(Effect.provide(services)),
  );
});

describe(pickIosCertificate, () => {
  // The kind a certificate got when it was stored before the kind was recorded.
  const older = certificate("older", "IOS_DISTRIBUTION");
  const development = { certificateType: "IOS_DEVELOPMENT", appleTeamId: "team-a" } as const;

  it.effect("offers a certificate that a stored development profile names as development", () =>
    Effect.gen(function* () {
      const { api, queries } = makeApi({
        certificates: [older, certificate("dist", "IOS_DISTRIBUTION")],
        profiles: [
          profile("dev-profile", {
            distributionType: "DEVELOPMENT",
            appleDistributionCertificateId: "older",
          }),
          profile("uploaded", {
            distributionType: "DEVELOPMENT",
            appleDistributionCertificateId: null,
          }),
        ],
      });
      mocks.promptSelect.mockReturnValueOnce("older").mockReturnValueOnce("dist");

      expect((yield* pickIosCertificate(api, development)).certId).toBe("older");
      yield* pickIosCertificate(api, { certificateType: "IOS_DISTRIBUTION" });

      expect(offered(0)).toStrictEqual(["__generate__", "older"]);
      expect(offered(1)).toStrictEqual(["__generate__", "dist"]);
      expect(queries).toStrictEqual([
        { distributionType: "DEVELOPMENT" },
        { distributionType: "DEVELOPMENT" },
      ]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("says how to correct a certificate that no profile names", () =>
    Effect.gen(function* () {
      const { api } = makeApi({ certificates: [older] });
      mocks.promptSelect.mockReturnValue("abort");

      const error = yield* pickIosCertificate(api, development).pipe(Effect.flip);

      expect(error.message).toContain("no development certificate available");
      expect((yield* TestConsole.logLines).join("\n")).toContain(
        "better-update credentials remove",
      );
    }).pipe(Effect.provide(humanServices)),
  );

  it.effect("gives no such advice when nothing is stored as distribution", () =>
    Effect.gen(function* () {
      const { api } = makeApi({ certificates: [certificate("b", "IOS_DISTRIBUTION", "team-b")] });
      mocks.promptSelect.mockReturnValue("abort");

      yield* pickIosCertificate(api, development).pipe(Effect.flip);

      expect((yield* TestConsole.logLines).join("\n")).not.toContain("credentials remove");
    }).pipe(Effect.provide(humanServices)),
  );
});

describe(resolveIosProfileId, () => {
  it.effect("replaces profiles of another certificate, expired ones and other teams'", () =>
    Effect.gen(function* () {
      const { api, queries } = makeApi({
        profiles: [
          profile("other-cert", { appleDistributionCertificateId: "cert-2" }),
          profile("expired", { validUntil: "2020-01-01T00:00:00Z" }),
          profile("other-team", { appleTeamId: "team-b" }),
        ],
      });

      expect(yield* resolveIosProfileId(api, input, setupContext)).toBe("profile-new");
      expect(mocks.promptConfirm).not.toHaveBeenCalled();
      expect(queries).toStrictEqual([
        { bundleIdentifier: "com.example.app", distributionType: "APP_STORE" },
      ]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("offers an uploaded profile without suggesting it", () =>
    Effect.gen(function* () {
      const { api } = makeApi({
        profiles: [profile("uploaded", { appleDistributionCertificateId: null })],
      });
      mocks.promptSelect.mockReturnValue("uploaded");

      expect(yield* resolveIosProfileId(api, input, setupContext)).toBe("uploaded");
      expect(mocks.promptConfirm).toHaveBeenCalledWith(expect.any(String), { initialValue: false });
      expect(mocks.promptSelect.mock.calls[0]![1][0]?.label).toContain("certificate unknown");
    }).pipe(Effect.provide(services)),
  );
});

describe(rebindIosBundle, () => {
  it.effect("offers only certificates and keys of the bundle's own Apple team", () =>
    Effect.gen(function* () {
      const { api, updates } = makeApi({
        certificates: [
          certificate("a", "IOS_DISTRIBUTION"),
          certificate("b", "IOS_DISTRIBUTION", "team-b"),
        ],
      });
      mocks.promptSelect.mockReturnValueOnce("a").mockReturnValueOnce("asc-a");

      yield* rebindIosBundle(api, input);

      expect(offered(0)).toStrictEqual(["__generate__", "a"]);
      expect(updates).toHaveLength(1);
    }).pipe(Effect.provide(services)),
  );

  it.effect("does not bind a certificate that was issued on another team", () =>
    Effect.gen(function* () {
      const certificates: object[] = [];
      const { api, updates } = makeApi({ certificates });
      mocks.promptSelect.mockReturnValueOnce("generate").mockReturnValueOnce("asc-a");
      mocks.issueCertificate.mockImplementation(() => {
        certificates.push(certificate("b", "IOS_DISTRIBUTION", "team-b"));
        return { id: "b" };
      });

      const error = yield* rebindIosBundle(api, input).pipe(Effect.flip);

      expect(offered(1)).toStrictEqual(["asc-a"]);
      expect(error.message).toContain("different Apple team");
      expect(updates).toStrictEqual([]);
      expect(mocks.createProfile).not.toHaveBeenCalled();
    }).pipe(Effect.provide(services)),
  );
});

describe(showIosBinding, () => {
  it.effect("prints nothing in --json mode, with or without a binding", () =>
    Effect.gen(function* () {
      const { api } = makeApi({ certificates: [certificate("cert-1", "IOS_DISTRIBUTION")] });

      yield* showIosBinding(api, input);
      yield* showIosBinding(api, { ...input, bundleIdentifier: "com.example.other" });

      expect(yield* TestConsole.logLines).toStrictEqual([]);
    }).pipe(Effect.provide(services)),
  );
});
