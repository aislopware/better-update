import {
  generateIdentity,
  generateVaultKey,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { toBase64 } from "@better-update/encoding";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Cause, Effect, Exit, FileSystem, Layer } from "effect";
import { TestConsole } from "effect/testing";

import type { Identity } from "@better-update/credentials-crypto";
import type { RequestContext } from "@expo/apple-utils";
// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory accepts a partial of the entire module shape; namespace import is the only way to satisfy ModuleMockFactoryWithHelper at compile time
import type * as AppleUtilsModule from "@expo/apple-utils";
import type { Context } from "effect";

import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { computeDeviceRosterHashHex } from "./credentials-generator";
import {
  generateAndUploadApnsKeyViaAppleId,
  listApnsKeysViaAppleId,
  revokeLocalApnsKey,
} from "./credentials-generator-apns";
import {
  generateAndUploadDistributionCertificate,
  generateAndUploadProvisioningProfile,
  listDistributionCerts,
  revokeDistributionCert,
} from "./credentials-generator-apple";
import { revokeLocalDistributionCertificate } from "./credentials-generator-apple-revoke";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { makeOutputModeLayer } from "./output-mode";
import { failureError } from "./test-utils";

import type { ApiClient } from "../services/api-client";
// eslint-disable-next-line import-plugin/no-namespace -- same reason: typed vi.mock factory needs the full module namespace type
import type * as AppleCertToP12Module from "./apple-cert-to-p12";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as AscCredentialsModule from "./asc-credentials";

// ── module-level mocks ──────────────────────────────────────────

const mocks = vi.hoisted(() => ({
  certificateGetAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  certificateDeleteAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  bundleIdFindAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  bundleIdCreateAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  profileCreateAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  deviceGetAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  deviceCreateAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  createCertAndP12Async: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  extractMetadataFromP12: vi.fn<(params: { p12Base64: string; password: string }) => unknown>(),
  keysCreateAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  keysDownloadAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  keysGetAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  keysGetInfoAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  keysRevokeAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  certificatesUpload: vi.fn<(...args: unknown[]) => unknown>(),
  certificatesDelete: vi.fn<(...args: unknown[]) => unknown>(),
  fetchAscCredentials: vi.fn<(...args: unknown[]) => unknown>(),
  applePushKeysUpload: vi.fn<(...args: unknown[]) => unknown>(),
  applePushKeysDelete: vi.fn<(...args: unknown[]) => unknown>(),
  // Stand-in for apple-utils' MaxKeysCreatedError so the SUT's instanceof check
  // (AppleUtils.Keys.MaxKeysCreatedError) resolves against the same constructor.
  MaxKeysCreatedError: class MaxKeysCreatedError extends Error {
    public override readonly name = "MaxKeysCreatedError";
  },
}));

vi.mock(import("./apple-cert-to-p12"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    extractMetadataFromP12: (params: { p12Base64: string; password: string }) =>
      Effect.sync(() => mocks.extractMetadataFromP12(params)),
  } as unknown as typeof AppleCertToP12Module;
});

vi.mock(
  import("./asc-credentials"),
  () =>
    ({
      fetchAscCredentials: (...args: unknown[]) =>
        Effect.sync(() => mocks.fetchAscCredentials(...args)),
    }) as unknown as typeof AscCredentialsModule,
);

vi.mock(import("@expo/apple-utils"), () => {
  const mocked = {
    Token: vi.fn<() => void>(),
    Certificate: {
      getAsync: mocks.certificateGetAsync,
      deleteAsync: mocks.certificateDeleteAsync,
    },
    BundleId: { findAsync: mocks.bundleIdFindAsync, createAsync: mocks.bundleIdCreateAsync },
    Profile: { createAsync: mocks.profileCreateAsync },
    Device: { getAsync: mocks.deviceGetAsync, createAsync: mocks.deviceCreateAsync },
    Keys: {
      createKeyAsync: mocks.keysCreateAsync,
      downloadKeyAsync: mocks.keysDownloadAsync,
      getKeysAsync: mocks.keysGetAsync,
      getKeyInfoAsync: mocks.keysGetInfoAsync,
      revokeKeyAsync: mocks.keysRevokeAsync,
      MaxKeysCreatedError: mocks.MaxKeysCreatedError,
      AppStoreKeyServiceConfigID: {
        APNS: "U27F4V844T",
        DEVICE_CHECK: "DQ8HTZ7739",
        MUSIC_KIT: "6A7HVUVQ3M",
      },
    },
    createCertificateAndP12Async: mocks.createCertAndP12Async,
    CertificateType: {
      IOS_DISTRIBUTION: "IOS_DISTRIBUTION",
      IOS_DEVELOPMENT: "IOS_DEVELOPMENT",
      DISTRIBUTION: "DISTRIBUTION",
      DEVELOPMENT: "DEVELOPMENT",
      MAC_APP_DISTRIBUTION: "MAC_APP_DISTRIBUTION",
      DEVELOPER_ID_APPLICATION: "DEVELOPER_ID_APPLICATION",
    },
    ProfileType: {
      IOS_APP_STORE: "IOS_APP_STORE",
      IOS_APP_ADHOC: "IOS_APP_ADHOC",
      IOS_APP_DEVELOPMENT: "IOS_APP_DEVELOPMENT",
      IOS_APP_INHOUSE: "IOS_APP_INHOUSE",
    },
    BundleIdPlatform: { IOS: "IOS" },
  };
  // Source code uses `import AppleUtils from "@expo/apple-utils"` (default import) because
  // the package is ncc-bundled CJS; Node ESM exposes module.exports as `default`. Mirror that
  // here so the default export resolves to the same flat namespace.
  return { ...mocked, default: mocked } as unknown as typeof AppleUtilsModule;
});

// ── helpers ─────────────────────────────────────────────────────

const certListItem = {
  id: "cert-local-1",
  serialNumber: "abc12345",
  appleTeamId: "team-uuid-1",
  certificateType: "IOS_DISTRIBUTION",
};

interface TestVault {
  readonly identity: Identity;
  readonly wrappedVaultKey: string;
}

/** Real identity + wrapped vault key so `sealForUpload`'s live unlock path works. */
const makeTestVault = Effect.gen(function* () {
  const identity = yield* Effect.promise(async () => generateIdentity());
  const vaultKey = generateVaultKey();
  const wrappedVaultKey = toBase64(
    yield* Effect.promise(async () => wrapVaultKey({ vaultKey, recipient: identity.publicKey })),
  );
  return { identity, wrappedVaultKey } satisfies TestVault;
});

interface RosterItem {
  readonly id: string;
  readonly identifier: string;
  readonly name: string;
  readonly enabled: boolean;
}

/** Payloads captured from api calls so tests can assert on them. */
const recordedDeviceSyncs: unknown[] = [];
const recordedProfileUploads: { deviceRosterHash?: string; isManaged?: boolean }[] = [];

const buildApi = (vault: TestVault, roster: readonly RosterItem[] = []) =>
  ({
    me: { get: () => Effect.succeed({ activeOrganization: { id: "org-1" } }) },
    devices: {
      syncDevices: (args: unknown) =>
        Effect.sync(() => {
          recordedDeviceSyncs.push(args);
          return { created: 0, linked: 0, unchanged: 0 };
        }),
      list: () => Effect.succeed({ items: roster, total: roster.length }),
    },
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
      getWrap: () => Effect.succeed({ vaultVersion: 1, wrappedKey: vault.wrappedVaultKey }),
    },
    appleDistributionCertificates: {
      list: () => Effect.succeed({ items: [certListItem] }),
      upload: mocks.certificatesUpload,
      delete: mocks.certificatesDelete,
    },
    appleProvisioningProfiles: {
      upload: (args: { payload: { deviceRosterHash?: string; isManaged?: boolean } }) =>
        Effect.sync(() => {
          recordedProfileUploads.push(args.payload);
          return {
            id: "profile-local-1",
            bundleIdentifier: "com.example.app",
            distributionType: "APP_STORE",
            profileName: "test",
            validUntil: "2030-01-01T00:00:00Z",
            developerPortalIdentifier: "dev-portal-1",
          };
        }),
    },
    ascApiKeys: {
      list: () =>
        Effect.succeed({
          items: [
            { id: "asc-team-1", appleTeamId: "team-uuid-1" },
            { id: "asc-team-2", appleTeamId: "team-uuid-2" },
            { id: "asc-no-team", appleTeamId: null },
          ],
        }),
    },
    appleTeams: {
      list: () =>
        Effect.succeed({
          items: [
            { id: "team-uuid-1", appleTeamId: "TEAM123456", name: null },
            { id: "team-uuid-2", appleTeamId: "OTHER12345", name: null },
          ],
        }),
    },
    applePushKeys: {
      list: () =>
        Effect.succeed({
          items: [{ id: "push-local-1", keyId: "GONEKEY999", appleTeamId: "team-uuid-1" }],
        }),
      upload: mocks.applePushKeysUpload,
      delete: mocks.applePushKeysDelete,
    },
  }) as unknown as ApiClient;

// FileSystem stub: the APNs generator references FileSystem in its rescue path,
// and every credential upload now resolves the linked project id best-effort
// (auto-bind, spec §1a) — the failing read makes that resolve to "not linked".
// Record writes so the upload-failure test can assert the .p8 was rescued to disk.
const pendingWrites = new Map<string, { content: string; mode: number | undefined }>();
const recordedWrites: { path: string; content: string; mode: number | undefined }[] = [];
const fsStubLayer = Layer.succeed(FileSystem.FileSystem, {
  readFileString: () => Effect.fail(new Error("no filesystem in tests")),
  // A private file is written under a temporary name, then renamed into place.
  readLink: () => Effect.fail(new Error("not a link")),
  stat: () => Effect.fail(new Error("no such file")),
  writeFile: (path: string, content: Uint8Array, options?: { readonly mode?: number }) =>
    Effect.sync(() => {
      pendingWrites.set(path, { content: new TextDecoder().decode(content), mode: options?.mode });
    }),
  rename: (from: string, to: string) =>
    Effect.sync(() => {
      const written = pendingWrites.get(from);
      if (written !== undefined) {
        recordedWrites.push({ path: to, ...written });
      }
    }),
} as unknown as Context.Service.Shape<typeof FileSystem.FileSystem>);

/** CliRuntime surfacing the env identity so the vault unlocks without a passphrase. */
const vaultLayer = (privateKey: string) =>
  Layer.mergeAll(
    fsStubLayer,
    makeInteractiveModeLayer(false),
    makeOutputModeLayer(false),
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

const context: RequestContext = { teamId: "TEAM123456", providerId: 100 };

beforeEach(() => {
  mocks.certificatesUpload.mockReturnValue(
    Effect.succeed({ id: "cert-local-1", appleTeamId: "team-uuid-1" }),
  );
  mocks.certificatesDelete.mockReturnValue(Effect.succeed({ deleted: true }));
  mocks.fetchAscCredentials.mockReturnValue({ keyId: "KEY1234567", issuerId: null, p8Pem: "" });
  pendingWrites.clear();
  recordedWrites.length = 0;
  recordedDeviceSyncs.length = 0;
  recordedProfileUploads.length = 0;
});

const PEM = "-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMG\n-----END PRIVATE KEY-----\n";
const apnsServiceList = [{ id: "U27F4V844T", name: "APNS", configurations: [] }];

const UDID_A = "00008020-001d09503c68002e";
const UDID_B = "fb55a12d0a917a55de9d773818bfb67586cf4484";
const UDID_C = "00008030-001078380cd9802e";

/** Apple with one certificate, listed only under `certificateType`. */
const listCertificatesUnder = (certificateType: string) =>
  mocks.certificateGetAsync.mockImplementation(async (...args: unknown[]) => {
    const { query } = args[1] as { query: { filter: { certificateType: string } } };
    return query.filter.certificateType === certificateType
      ? [{ id: "cert-asc-1", attributes: { serialNumber: "abc12345" } }]
      : [];
  });

const issuedCertificate = {
  certificateP12: btoa("fake-p12"),
  password: "fake-password",
  certificate: { id: "PORTALCERT" },
};

const issuedMetadata = {
  serialNumber: "ABC123",
  validFrom: "2026-01-01T00:00:00Z",
  validUntil: "2027-01-01T00:00:00Z",
  appleTeamId: "TEAM123456",
  appleTeamName: null,
  developerIdIdentifier: null,
  commonName: "iPhone Distribution: Example",
  certificateType: "IOS_DISTRIBUTION",
};

// ── tests ──────────────────────────────────────────────────────

describe(generateAndUploadProvisioningProfile, () => {
  it.effect("APP_STORE: skips device collection and uses existing bundle id", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([
        {
          id: "cert-asc-1",
          attributes: { serialNumber: "abc12345" },
        },
      ]);
      mocks.bundleIdFindAsync.mockResolvedValue({ id: "bundle-asc-1" });
      mocks.profileCreateAsync.mockResolvedValue({
        attributes: { profileContent: btoa("fake-profile") },
      });

      const api = buildApi(yield* makeTestVault);
      const result = yield* generateAndUploadProvisioningProfile(api, {
        context,
        distributionCertificateId: "cert-local-1",
        bundleIdentifier: "com.example.app",
        distributionType: "APP_STORE",
      });

      expect(result.id).toBe("profile-local-1");
      // The raw .mobileprovision bytes are returned for inline install (build path).
      expect(result.profileBase64).toBe(btoa("fake-profile"));
      expect(mocks.bundleIdFindAsync).toHaveBeenCalledTimes(1);
      expect(mocks.bundleIdCreateAsync).not.toHaveBeenCalled();
      expect(mocks.deviceGetAsync).not.toHaveBeenCalled();
      const [, profileArgs] = mocks.profileCreateAsync.mock.calls[0] as [
        unknown,
        { bundleId: string; certificates: string[]; devices: string[]; profileType: string },
      ];
      expect(profileArgs.bundleId).toBe("bundle-asc-1");
      expect(profileArgs.certificates).toStrictEqual(["cert-asc-1"]);
      expect(profileArgs.devices).toStrictEqual([]);
      expect(profileArgs.profileType).toBe("IOS_APP_STORE");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );

  it.effect("never registers an App Clip as a standalone App ID", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([
        { id: "cert-asc-1", attributes: { serialNumber: "abc12345" } },
      ]);
      mocks.bundleIdFindAsync.mockResolvedValue(null);

      const error = yield* Effect.flip(
        generateAndUploadProvisioningProfile(buildApi(yield* makeTestVault), {
          context,
          distributionCertificateId: "cert-local-1",
          bundleIdentifier: "com.example.app.Clip",
          distributionType: "APP_STORE",
          appClip: true,
        }),
      );

      expect(error).toMatchObject({ message: expect.stringContaining("--app-clip") });
      expect(mocks.bundleIdCreateAsync).not.toHaveBeenCalled();
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );

  it.effect(
    "AD_HOC: fingerprints the backend roster's UDIDs and attaches every matching portal record",
    () =>
      Effect.gen(function* () {
        mocks.certificateGetAsync.mockResolvedValue([
          { id: "cert-asc-1", attributes: { serialNumber: "abc12345" } },
        ]);
        mocks.bundleIdFindAsync.mockResolvedValue(null);
        mocks.bundleIdCreateAsync.mockResolvedValue({ id: "bundle-asc-new" });
        // Apple lists device A twice (disable + re-add keeps the UDID) — both
        // records attach, but the fingerprint must collapse them to one UDID.
        mocks.deviceGetAsync.mockResolvedValue([
          { id: "rec-a1", attributes: { udid: UDID_A, name: "iPhone A", deviceClass: "IPHONE" } },
          {
            id: "rec-a2",
            attributes: { udid: UDID_A.toUpperCase(), name: "iPhone A", deviceClass: "IPHONE" },
          },
          { id: "rec-b", attributes: { udid: UDID_B, name: "iPhone B", deviceClass: "IPHONE" } },
        ]);
        mocks.profileCreateAsync.mockResolvedValue({
          attributes: { profileContent: btoa("fake-adhoc") },
        });

        const api = buildApi(yield* makeTestVault, [
          { id: "dev-a", identifier: UDID_A, name: "iPhone A", enabled: true },
          { id: "dev-b", identifier: UDID_B, name: "iPhone B", enabled: true },
          { id: "dev-off", identifier: UDID_C, name: "Disabled", enabled: false },
        ]);
        yield* generateAndUploadProvisioningProfile(api, {
          context,
          distributionCertificateId: "cert-local-1",
          bundleIdentifier: "com.example.app",
          distributionType: "AD_HOC",
        });

        expect(mocks.bundleIdCreateAsync).toHaveBeenCalledTimes(1);
        // The portal snapshot is pull-reconciled into the backend first.
        expect(recordedDeviceSyncs).toHaveLength(1);
        const [, profileArgs] = mocks.profileCreateAsync.mock.calls[0] as [
          unknown,
          { profileType: string; devices: string[] },
        ];
        expect(profileArgs.profileType).toBe("IOS_APP_ADHOC");
        expect(profileArgs.devices).toStrictEqual(["rec-a1", "rec-a2", "rec-b"]);
        expect(recordedProfileUploads[0]?.isManaged).toBe(true);
        // Fingerprint = enabled roster UDIDs — duplicate portal records and the
        // disabled device do not shift it.
        expect(recordedProfileUploads[0]?.deviceRosterHash).toBe(
          computeDeviceRosterHashHex([UDID_A, UDID_B]),
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );

  it.effect("AD_HOC: registers backend-only devices on the portal before provisioning", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([
        { id: "cert-asc-1", attributes: { serialNumber: "abc12345" } },
      ]);
      mocks.bundleIdFindAsync.mockResolvedValue({ id: "bundle-asc-1" });
      mocks.deviceGetAsync.mockResolvedValue([
        { id: "rec-a", attributes: { udid: UDID_A, name: "iPhone A", deviceClass: "IPHONE" } },
      ]);
      mocks.deviceCreateAsync.mockResolvedValue({
        id: "rec-new",
        attributes: { udid: UDID_B, name: "iPhone B", deviceClass: "IPHONE" },
      });
      mocks.profileCreateAsync.mockResolvedValue({
        attributes: { profileContent: btoa("fake-adhoc") },
      });

      const api = buildApi(yield* makeTestVault, [
        { id: "dev-a", identifier: UDID_A, name: "iPhone A", enabled: true },
        { id: "dev-b", identifier: UDID_B, name: "iPhone B", enabled: true },
      ]);
      yield* generateAndUploadProvisioningProfile(api, {
        context,
        distributionCertificateId: "cert-local-1",
        bundleIdentifier: "com.example.app",
        distributionType: "AD_HOC",
      });

      expect(mocks.deviceCreateAsync).toHaveBeenCalledTimes(1);
      const [, createArgs] = mocks.deviceCreateAsync.mock.calls[0] as [
        unknown,
        { udid: string; platform: string },
      ];
      expect(createArgs.udid).toBe(UDID_B);
      const [, profileArgs] = mocks.profileCreateAsync.mock.calls[0] as [
        unknown,
        { devices: string[] },
      ];
      expect(profileArgs.devices).toStrictEqual(["rec-a", "rec-new"]);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );

  it.effect("AD_HOC: a --device-ids subset is stored unmanaged without a fingerprint", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([
        { id: "cert-asc-1", attributes: { serialNumber: "abc12345" } },
      ]);
      mocks.bundleIdFindAsync.mockResolvedValue({ id: "bundle-asc-1" });
      mocks.deviceGetAsync.mockResolvedValue([
        { id: "rec-a", attributes: { udid: UDID_A, name: "iPhone A", deviceClass: "IPHONE" } },
        { id: "rec-b", attributes: { udid: UDID_B, name: "iPhone B", deviceClass: "IPHONE" } },
      ]);
      mocks.profileCreateAsync.mockResolvedValue({
        attributes: { profileContent: btoa("fake-adhoc") },
      });

      const api = buildApi(yield* makeTestVault, [
        { id: "dev-a", identifier: UDID_A, name: "iPhone A", enabled: true },
        { id: "dev-b", identifier: UDID_B, name: "iPhone B", enabled: true },
      ]);
      yield* generateAndUploadProvisioningProfile(api, {
        context,
        distributionCertificateId: "cert-local-1",
        bundleIdentifier: "com.example.app",
        distributionType: "AD_HOC",
        deviceIds: ["dev-a"],
      });

      const [, profileArgs] = mocks.profileCreateAsync.mock.calls[0] as [
        unknown,
        { devices: string[] },
      ];
      expect(profileArgs.devices).toStrictEqual(["rec-a"]);
      expect(recordedProfileUploads[0]?.isManaged).toBe(false);
      expect(recordedProfileUploads[0]?.deviceRosterHash).toBeUndefined();
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );

  it.effect("fails when Apple has no matching certificate for the local serial number", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([
        { id: "cert-asc-other", attributes: { serialNumber: "zz9999" } },
      ]);
      mocks.bundleIdFindAsync.mockResolvedValue({ id: "bundle-asc-1" });

      const api = buildApi(yield* makeTestVault);
      const exit = yield* Effect.exit(
        generateAndUploadProvisioningProfile(api, {
          context,
          distributionCertificateId: "cert-local-1",
          bundleIdentifier: "com.example.app",
          distributionType: "APP_STORE",
        }),
      );

      expect(exit._tag).toBe("Failure");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );

  it.effect("finds an Apple Distribution certificate, which Apple files under DISTRIBUTION", () =>
    Effect.gen(function* () {
      listCertificatesUnder("DISTRIBUTION");
      mocks.bundleIdFindAsync.mockResolvedValue({ id: "bundle-asc-1" });
      mocks.profileCreateAsync.mockResolvedValue({
        attributes: { profileContent: btoa("fake-profile") },
      });

      yield* generateAndUploadProvisioningProfile(buildApi(yield* makeTestVault), {
        context,
        distributionCertificateId: "cert-local-1",
        bundleIdentifier: "com.example.app",
        distributionType: "APP_STORE",
      });

      const [, profileArgs] = mocks.profileCreateAsync.mock.calls[0] as [
        unknown,
        { certificates: string[] },
      ];
      expect(profileArgs.certificates).toStrictEqual(["cert-asc-1"]);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );

  it.effect("names both kinds when a distribution certificate is used for development", () =>
    Effect.gen(function* () {
      listCertificatesUnder("IOS_DISTRIBUTION");
      mocks.bundleIdFindAsync.mockResolvedValue({ id: "bundle-asc-1" });

      const error = yield* generateAndUploadProvisioningProfile(buildApi(yield* makeTestVault), {
        context,
        distributionCertificateId: "cert-local-1",
        bundleIdentifier: "com.example.app",
        distributionType: "DEVELOPMENT",
      }).pipe(Effect.flip);

      expect(error.message).toContain("needs a development certificate");
      expect(error.message).toContain("IOS_DISTRIBUTION");
      expect(mocks.profileCreateAsync).not.toHaveBeenCalled();
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );

  it.effect("returns the devices the profile leaves out", () =>
    Effect.gen(function* () {
      listCertificatesUnder("IOS_DISTRIBUTION");
      mocks.bundleIdFindAsync.mockResolvedValue({ id: "bundle-asc-1" });
      mocks.deviceGetAsync.mockResolvedValue([
        { id: "rec-a", attributes: { udid: UDID_A, name: "iPhone A", deviceClass: "IPHONE" } },
      ]);
      mocks.deviceCreateAsync.mockRejectedValue(new Error("still processing"));
      mocks.profileCreateAsync.mockResolvedValue({
        attributes: { profileContent: btoa("fake-adhoc") },
      });

      const api = buildApi(yield* makeTestVault, [
        { id: "dev-a", identifier: UDID_A, name: "iPhone A", enabled: true },
        { id: "dev-b", identifier: UDID_B, name: "iPhone B", enabled: true },
      ]);
      const result = yield* generateAndUploadProvisioningProfile(api, {
        context,
        distributionCertificateId: "cert-local-1",
        bundleIdentifier: "com.example.app",
        distributionType: "AD_HOC",
      });

      expect(result.unprovisionableDevices).toStrictEqual([UDID_B]);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity")))),
  );
});

describe(generateAndUploadDistributionCertificate, () => {
  it.effect("maps Apple cert-limit message to CertificateLimitError", () =>
    Effect.gen(function* () {
      mocks.createCertAndP12Async.mockRejectedValue(
        new Error(
          "There is a problem with the request entity - You already have a current iOS Distribution certificate or a pending certificate request.",
        ),
      );

      const vault = yield* makeTestVault;
      const api = buildApi(vault);
      const exit = yield* Effect.exit(
        generateAndUploadDistributionCertificate(api, {
          context,
          certificateType: "IOS_DISTRIBUTION",
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(failureTag(exit)).toBe("CertificateLimitError");
    }),
  );

  it.effect("maps unrelated apple-utils failures to AppleIdGenerateFailedError", () =>
    Effect.gen(function* () {
      mocks.createCertAndP12Async.mockRejectedValue(new Error("network down"));

      const vault = yield* makeTestVault;
      const api = buildApi(vault);
      const exit = yield* Effect.exit(
        generateAndUploadDistributionCertificate(api, {
          context,
          certificateType: "IOS_DISTRIBUTION",
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(failureTag(exit)).toBe("AppleIdGenerateFailedError");
    }),
  );

  // Regression: previously returned metadata.appleTeamId (the Apple Developer string from
  // p12 OU, e.g. "ABCDE12345") instead of the apple_teams row UUID from the API response.
  // Caller then sent the Apple string to POST /ios-bundle-configurations, hitting a
  // FOREIGN KEY violation against apple_teams(id) and a 500 → opaque "Decode error".
  it.effect("returns the apple_teams UUID alongside the Apple Developer identifier", () =>
    Effect.gen(function* () {
      mocks.createCertAndP12Async.mockResolvedValue({
        certificateP12: btoa("fake-p12"),
        password: "fake-password",
        certificate: { id: "cert-developer-portal-1" },
      });
      mocks.extractMetadataFromP12.mockReturnValue({
        serialNumber: "ABC123",
        validFrom: "2026-01-01T00:00:00Z",
        validUntil: "2027-01-01T00:00:00Z",
        appleTeamId: "TEAM123456",
        appleTeamName: "Acme Inc.",
        developerIdIdentifier: null,
        commonName: "iPhone Distribution: Acme",
        certificateType: "IOS_DISTRIBUTION",
      });

      const vault = yield* makeTestVault;
      const api = buildApi(vault);
      const result = yield* generateAndUploadDistributionCertificate(api, {
        context,
        certificateType: "IOS_DISTRIBUTION",
      }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(result.id).toBe("cert-local-1");
      expect(result.appleTeamId).toBe("team-uuid-1");
      expect(result.appleTeamIdentifier).toBe("TEAM123456");
      expect(result.developerPortalIdentifier).toBe("cert-developer-portal-1");
    }),
  );
});

describe("a certificate that cannot be stored", () => {
  it.effect("asks Apple for nothing when the vault does not open", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        generateAndUploadDistributionCertificate(buildApi(yield* makeTestVault), {
          context,
          certificateType: "IOS_DISTRIBUTION",
        }),
      );

      expect(exit._tag).toBe("Failure");
      expect(mocks.createCertAndP12Async).not.toHaveBeenCalled();
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("wrong-identity")))),
  );

  it.effect("saves the .p12 and its password when the upload fails, and prints neither", () =>
    Effect.gen(function* () {
      mocks.createCertAndP12Async.mockResolvedValue(issuedCertificate);
      mocks.extractMetadataFromP12.mockReturnValue(issuedMetadata);
      mocks.certificatesUpload.mockReturnValue(Effect.fail(new Error("upload boom")));

      const vault = yield* makeTestVault;
      const error = yield* generateAndUploadDistributionCertificate(buildApi(vault), {
        context,
        certificateType: "IOS_DISTRIBUTION",
      }).pipe(
        Effect.flip,
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(recordedWrites).toStrictEqual([
        { path: "AppleCertificate_PORTALCERT.p12", content: "fake-p12", mode: 0o600 },
        {
          path: "AppleCertificate_PORTALCERT.p12.password",
          content: "fake-password",
          mode: 0o600,
        },
      ]);
      expect(error.message).toContain("upload boom");
      expect(error.message).toContain("--file AppleCertificate_PORTALCERT.p12 ");
      expect(error.message).not.toContain("fake-password");
    }),
  );

  it.effect("saves them when the user cancels during the upload", () =>
    Effect.gen(function* () {
      mocks.createCertAndP12Async.mockResolvedValue(issuedCertificate);
      mocks.extractMetadataFromP12.mockReturnValue(issuedMetadata);
      mocks.certificatesUpload.mockReturnValue(Effect.interrupt);

      const vault = yield* makeTestVault;
      const exit = yield* Effect.exit(
        generateAndUploadDistributionCertificate(buildApi(vault), {
          context,
          certificateType: "IOS_DISTRIBUTION",
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true);
      expect(recordedWrites).toHaveLength(2);
      expect((yield* TestConsole.errorLines).map(String).join("\n")).toContain(
        "AppleCertificate_PORTALCERT.p12",
      );
    }),
  );
});

describe(revokeLocalDistributionCertificate, () => {
  const revoke = (ascApiKeyId: string) =>
    Effect.gen(function* () {
      const api = buildApi(yield* makeTestVault);
      return yield* revokeLocalDistributionCertificate(api, {
        ascApiKeyId,
        distributionCertificateId: "cert-local-1",
      });
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity"))));

  it.effect("revokes an Apple Distribution certificate, then deletes the stored copy", () =>
    Effect.gen(function* () {
      listCertificatesUnder("DISTRIBUTION");
      mocks.certificateDeleteAsync.mockResolvedValue(undefined);

      const result = yield* revoke("asc-team-1");

      expect(result).toMatchObject({ revokedOnApple: true, deletedLocally: true });
      expect(mocks.certificateDeleteAsync).toHaveBeenCalledWith(expect.anything(), {
        id: "cert-asc-1",
      });
    }),
  );

  it.effect("deletes the stored copy when the certificate's own team no longer lists it", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([]);

      const result = yield* revoke("asc-team-1");

      expect(result).toMatchObject({ revokedOnApple: false, deletedLocally: true });
    }),
  );

  it.effect("refuses a key of another team before calling Apple", () =>
    Effect.gen(function* () {
      const error = yield* revoke("asc-team-2").pipe(Effect.flip);

      expect(error.message).toContain("TEAM123456");
      expect(error.message).toContain("OTHER12345");
      expect(mocks.certificateGetAsync).not.toHaveBeenCalled();
      expect(mocks.certificatesDelete).not.toHaveBeenCalled();
    }),
  );

  it.effect("keeps the stored copy when a team-less key does not list the certificate", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([]);

      const error = yield* revoke("asc-no-team").pipe(Effect.flip);

      expect(error.message).toContain("no known Apple team");
      expect(mocks.certificatesDelete).not.toHaveBeenCalled();
    }),
  );
});

describe(listDistributionCerts, () => {
  it.effect("maps Apple Certificate.getAsync items to summaries", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([
        {
          id: "cert-asc-1",
          attributes: {
            serialNumber: "ABC123",
            displayName: "iOS Distribution: Acme",
            certificateType: "IOS_DISTRIBUTION",
            expirationDate: "2030-01-01T00:00:00.000+0000",
          },
        },
      ]);

      const result = yield* listDistributionCerts(context, "MAC_APP_DISTRIBUTION");

      expect(result).toStrictEqual([
        {
          developerPortalIdentifier: "cert-asc-1",
          serialNumber: "ABC123",
          displayName: "iOS Distribution: Acme",
          certificateType: "IOS_DISTRIBUTION",
          expirationDate: "2030-01-01T00:00:00.000+0000",
        },
      ]);
      const [, args] = mocks.certificateGetAsync.mock.calls[0] as [
        unknown,
        { query: { filter: { certificateType: string } } },
      ];
      expect(args.query.filter.certificateType).toBe("MAC_APP_DISTRIBUTION");
    }),
  );

  it.effect("lists the universal certificates with the iOS-only ones of the same kind", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([]);

      yield* listDistributionCerts(context, "IOS_DEVELOPMENT");

      expect(
        mocks.certificateGetAsync.mock.calls.map(
          ([, args]) =>
            (args as { query: { filter: { certificateType: string } } }).query.filter
              .certificateType,
        ),
      ).toStrictEqual(["IOS_DEVELOPMENT", "DEVELOPMENT"]);
    }),
  );

  it.effect("lists both Developer ID generations, which share Apple's limit", () =>
    Effect.gen(function* () {
      mocks.certificateGetAsync.mockResolvedValue([]);

      const result = yield* listDistributionCerts(context, "DEVELOPER_ID_APPLICATION");

      expect(result).toStrictEqual([]);
      const queried = (
        mocks.certificateGetAsync.mock.calls as [
          unknown,
          { query: { filter: { certificateType: string } } },
        ][]
      ).map(([, args]) => args.query.filter.certificateType);
      expect(queried.toSorted()).toStrictEqual([
        "DEVELOPER_ID_APPLICATION",
        "DEVELOPER_ID_APPLICATION_G2",
      ]);
    }),
  );
});

describe(revokeDistributionCert, () => {
  it.effect("invokes Certificate.deleteAsync with the developer-portal id", () =>
    Effect.gen(function* () {
      mocks.certificateDeleteAsync.mockResolvedValue(undefined);

      yield* revokeDistributionCert(context, "cert-asc-1");

      expect(mocks.certificateDeleteAsync).toHaveBeenCalledTimes(1);
      const [, args] = mocks.certificateDeleteAsync.mock.calls[0] as [unknown, { id: string }];
      expect(args.id).toBe("cert-asc-1");
    }),
  );
});

// v4 flattened `Cause` into `reasons`, so the old `cause.toJSON().failure`
// shape is gone; the first `Fail` value is read through `failureError`.
const failureTag = (exit: Exit.Exit<unknown, { readonly _tag: string }>): string | undefined =>
  failureError(exit)?._tag;

describe(generateAndUploadApnsKeyViaAppleId, () => {
  it.effect("creates an APNs key, downloads it, and uploads only the sealed envelope", () =>
    Effect.gen(function* () {
      mocks.keysCreateAsync.mockResolvedValue({
        id: "APNSKEY123",
        name: "my key",
        canDownload: true,
        canRevoke: true,
        services: [],
      });
      mocks.keysDownloadAsync.mockResolvedValue(PEM);
      mocks.applePushKeysUpload.mockReturnValue(Effect.succeed({ id: "push-local-1" }));

      const vault = yield* makeTestVault;
      const api = buildApi(vault);
      const result = yield* generateAndUploadApnsKeyViaAppleId(api, {
        context,
        appleTeamIdentifier: "TEAM1234",
        appleTeamName: "Acme Inc.",
        name: "my key",
      }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(result.id).toBe("push-local-1");
      expect(result.keyId).toBe("APNSKEY123");
      const [, createArgs] = mocks.keysCreateAsync.mock.calls[0] as [unknown, { isApns?: boolean }];
      expect(createArgs.isApns).toBe(true);
      const [, downloadArgs] = mocks.keysDownloadAsync.mock.calls[0] as [unknown, { id: string }];
      expect(downloadArgs.id).toBe("APNSKEY123");
      // E2E: the upload body carries the sealed envelope + public metadata, never the raw PEM.
      const [uploadArg] = mocks.applePushKeysUpload.mock.calls[0] as [
        {
          payload: {
            keyId: string;
            appleTeamIdentifier: string;
            appleTeamName?: string;
            ciphertext: string;
          };
        },
      ];
      expect(uploadArg.payload.keyId).toBe("APNSKEY123");
      expect(uploadArg.payload.appleTeamIdentifier).toBe("TEAM1234");
      expect(uploadArg.payload.appleTeamName).toBe("Acme Inc.");
      expect(uploadArg.payload.ciphertext).toBeTypeOf("string");
      expect(JSON.stringify(uploadArg.payload)).not.toContain("BEGIN PRIVATE KEY");
      expect(recordedWrites).toHaveLength(0);
    }),
  );

  it.effect("maps apple-utils MaxKeysCreatedError to ApnsKeyLimitError", () =>
    Effect.gen(function* () {
      mocks.keysCreateAsync.mockRejectedValue(new mocks.MaxKeysCreatedError("too many keys"));

      const vault = yield* makeTestVault;
      const api = buildApi(vault);
      const exit = yield* Effect.exit(
        generateAndUploadApnsKeyViaAppleId(api, {
          context,
          appleTeamIdentifier: "TEAM1234",
          appleTeamName: null,
          name: "x",
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(failureTag(exit)).toBe("ApnsKeyLimitError");
    }),
  );

  // Real Apple behavior (verified live): at the cap, createKeyAsync rejects with a
  // plain server error, NOT a typed MaxKeysCreatedError — so the wording must be matched.
  it.effect("maps Apple's plain key-limit error message to ApnsKeyLimitError", () =>
    Effect.gen(function* () {
      mocks.keysCreateAsync.mockRejectedValue(
        new Error(
          "Apple provided the following error info:\nYou have already reached the maximum allowed number of team scoped Keys for this service in production and sandbox environments.",
        ),
      );

      const vault = yield* makeTestVault;
      const api = buildApi(vault);
      const exit = yield* Effect.exit(
        generateAndUploadApnsKeyViaAppleId(api, {
          context,
          appleTeamIdentifier: "TEAM1234",
          appleTeamName: null,
          name: "x",
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(failureTag(exit)).toBe("ApnsKeyLimitError");
    }),
  );

  it.effect("creates no key when the vault does not open", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        generateAndUploadApnsKeyViaAppleId(buildApi(yield* makeTestVault), {
          context,
          appleTeamIdentifier: "TEAM123456",
          appleTeamName: null,
          name: "x",
        }),
      );

      expect(exit._tag).toBe("Failure");
      expect(mocks.keysCreateAsync).not.toHaveBeenCalled();
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("wrong-identity")))),
  );

  it.effect("surfaces a download failure without swallowing the orphaned key", () =>
    Effect.gen(function* () {
      mocks.keysCreateAsync.mockResolvedValue({
        id: "APNSKEY123",
        name: "n",
        canDownload: true,
        canRevoke: true,
        services: [],
      });
      mocks.keysDownloadAsync.mockRejectedValue(new Error("download exploded"));

      const vault = yield* makeTestVault;
      const api = buildApi(vault);
      const exit = yield* Effect.exit(
        generateAndUploadApnsKeyViaAppleId(api, {
          context,
          appleTeamIdentifier: "TEAM1234",
          appleTeamName: null,
          name: "x",
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(failureTag(exit)).toBe("AppleIdGenerateFailedError");
      expect(recordedWrites).toHaveLength(0);
    }),
  );

  it.effect("rescues the .p8 to disk when upload fails after the one-shot download", () =>
    Effect.gen(function* () {
      mocks.keysCreateAsync.mockResolvedValue({
        id: "APNSKEY123",
        name: "n",
        canDownload: true,
        canRevoke: true,
        services: [],
      });
      mocks.keysDownloadAsync.mockResolvedValue(PEM);
      mocks.applePushKeysUpload.mockReturnValue(Effect.fail(new Error("upload boom")));

      const vault = yield* makeTestVault;
      const api = buildApi(vault);
      const exit = yield* Effect.exit(
        generateAndUploadApnsKeyViaAppleId(api, {
          context,
          appleTeamIdentifier: "TEAM1234",
          appleTeamName: null,
          name: "x",
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer(vault.identity.privateKey))),
      );

      expect(failureTag(exit)).toBe("AppleIdGenerateFailedError");
      expect(recordedWrites).toHaveLength(1);
      expect(recordedWrites[0]?.path).toBe("AuthKey_APNSKEY123.p8");
      expect(recordedWrites[0]?.mode).toBe(0o600);
      expect(recordedWrites[0]?.content).toContain("BEGIN PRIVATE KEY");
    }),
  );
});

describe(listApnsKeysViaAppleId, () => {
  it.effect("returns only APNs keys with their revocability", () =>
    Effect.gen(function* () {
      mocks.keysGetAsync.mockResolvedValue([{ id: "k1" }, { id: "k2" }]);
      mocks.keysGetInfoAsync.mockImplementation(async (...args: unknown[]) => {
        const { id } = args[1] as { id: string };
        return id === "k1"
          ? {
              id: "k1",
              name: "apns one",
              canDownload: false,
              canRevoke: true,
              services: apnsServiceList,
            }
          : {
              id: "k2",
              name: "devicecheck",
              canDownload: false,
              canRevoke: true,
              services: [{ id: "DQ8HTZ7739", name: "DeviceCheck", configurations: [] }],
            };
      });

      const result = yield* listApnsKeysViaAppleId(context);

      expect(result).toStrictEqual([
        { developerPortalKeyId: "k1", name: "apns one", canRevoke: true },
      ]);
    }),
  );
});

describe("revoking what is shared with all projects", () => {
  /** The API as seen by an org admin or somebody else, with the Apple team shared. */
  const sharedApi = (isOrgAdmin: boolean) =>
    Effect.gen(function* () {
      const api = buildApi(yield* makeTestVault);
      return {
        ...api,
        me: { get: () => Effect.succeed({ canManageOrgSettings: isOrgAdmin }) },
        appleTeams: {
          list: () => Effect.succeed({ items: [{ id: "team-uuid-1", boundToAllProjects: true }] }),
        },
      } as unknown as ApiClient;
    });
  const certificate = (api: ApiClient, keepLocal = false) =>
    revokeLocalDistributionCertificate(api, {
      ascApiKeyId: "asc-team-1",
      distributionCertificateId: "cert-local-1",
      keepLocal,
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, vaultLayer("unused-identity"))));

  beforeEach(() => {
    vi.clearAllMocks();
    listCertificatesUnder("DISTRIBUTION");
    mocks.certificateDeleteAsync.mockResolvedValue(undefined);
  });

  // Apple's side cannot be undone, so the server's refusal must not come after it.
  it.effect("stops before Apple when the stored copy could not be deleted", () =>
    Effect.gen(function* () {
      const api = yield* sharedApi(false);
      const push = revokeLocalApnsKey(api, {
        context,
        pushKeyId: "push-local-1",
        keyId: "APNSKEY123",
        keepLocal: false,
      });
      const errors = [yield* Effect.flip(certificate(api)), yield* Effect.flip(push)];
      const refused = expect.stringContaining("only an org admin can delete the stored copy");
      expect(errors.map((error) => error.message)).toStrictEqual([refused, refused]);
      expect(mocks.certificateGetAsync).not.toHaveBeenCalled();
      expect(mocks.certificateDeleteAsync).not.toHaveBeenCalled();
      expect(mocks.keysGetAsync).not.toHaveBeenCalled();
    }),
  );

  it.effect("revokes for an org admin, and for anybody who keeps the stored copy", () =>
    Effect.gen(function* () {
      const byAdmin = yield* certificate(yield* sharedApi(true));
      expect(byAdmin).toMatchObject({ revokedOnApple: true, deletedLocally: true });
      const kept = yield* certificate(yield* sharedApi(false), true);
      expect(kept).toMatchObject({ revokedOnApple: true, deletedLocally: false });
    }),
  );
});

describe(revokeLocalApnsKey, () => {
  it.effect("revokes on Apple and deletes locally when the key is still present", () =>
    Effect.gen(function* () {
      mocks.keysGetAsync.mockResolvedValue([{ id: "APNSKEY123" }]);
      mocks.keysGetInfoAsync.mockResolvedValue({
        id: "APNSKEY123",
        name: "n",
        canDownload: false,
        canRevoke: true,
        services: apnsServiceList,
      });
      mocks.keysRevokeAsync.mockResolvedValue(undefined);
      mocks.applePushKeysDelete.mockReturnValue(Effect.succeed({ deleted: true }));

      const api = buildApi(yield* makeTestVault);
      const result = yield* revokeLocalApnsKey(api, {
        context,
        pushKeyId: "push-local-1",
        keyId: "APNSKEY123",
        keepLocal: false,
      });

      expect(result).toStrictEqual({
        localId: "push-local-1",
        keyId: "APNSKEY123",
        revokedOnApple: true,
        deletedLocally: true,
      });
      expect(mocks.keysRevokeAsync).toHaveBeenCalledTimes(1);
      expect(mocks.applePushKeysDelete).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("keeps the local copy and skips delete when keepLocal is set", () =>
    Effect.gen(function* () {
      mocks.keysGetAsync.mockResolvedValue([{ id: "APNSKEY123" }]);
      mocks.keysGetInfoAsync.mockResolvedValue({
        id: "APNSKEY123",
        name: "n",
        canDownload: false,
        canRevoke: true,
        services: apnsServiceList,
      });
      mocks.keysRevokeAsync.mockResolvedValue(undefined);

      const api = buildApi(yield* makeTestVault);
      const result = yield* revokeLocalApnsKey(api, {
        context,
        pushKeyId: "push-local-1",
        keyId: "APNSKEY123",
        keepLocal: true,
      });

      expect(result.deletedLocally).toBe(false);
      expect(mocks.applePushKeysDelete).not.toHaveBeenCalled();
    }),
  );

  it.effect("does not revoke a key already gone from the portal but still deletes locally", () =>
    Effect.gen(function* () {
      mocks.keysGetAsync.mockResolvedValue([]);
      mocks.applePushKeysDelete.mockReturnValue(Effect.succeed({ deleted: true }));

      const api = buildApi(yield* makeTestVault);
      const result = yield* revokeLocalApnsKey(api, {
        context,
        pushKeyId: "push-local-1",
        keyId: "GONEKEY999",
        keepLocal: false,
      });

      expect(result.revokedOnApple).toBe(false);
      expect(result.deletedLocally).toBe(true);
      expect(mocks.keysRevokeAsync).not.toHaveBeenCalled();
      expect(mocks.applePushKeysDelete).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("keeps the stored .p8 when the session is on another team", () =>
    Effect.gen(function* () {
      mocks.keysGetAsync.mockResolvedValue([]);

      const error = yield* revokeLocalApnsKey(buildApi(yield* makeTestVault), {
        context: { teamId: "OTHER12345", providerId: 100 },
        pushKeyId: "push-local-1",
        keyId: "GONEKEY999",
        keepLocal: false,
      }).pipe(Effect.flip);

      expect(error.message).toContain("TEAM123456");
      expect(error.message).toContain("OTHER12345");
      expect(mocks.applePushKeysDelete).not.toHaveBeenCalled();
    }),
  );
});
