import path from "node:path";

import {
  generateIdentity,
  generateVaultKey,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { toBase64 } from "@better-update/encoding";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";
import forge from "node-forge";

import {
  AuthRequiredError,
  CredentialsJsonError,
  PartialCompletionError,
} from "../../../lib/exit-codes";
import { makeInteractiveModeLayer } from "../../../lib/interactive-mode";
import { makeOutputModeLayer } from "../../../lib/output-mode";
import { makeTestVault } from "../../../lib/test-vault";
import { ApiClientService } from "../../../services/api-client";
import { CliRuntime } from "../../../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../../../services/device-unlock-memo";
import { IdentityStore } from "../../../services/identity-store";
import { runPush } from "./push";

import type { ApiClient } from "../../../services/api-client";

const PASSWORD = "pw";

// Both files are inspected locally before the first request, so they must be real.
const makeSigningFiles = () => {
  const keys = forge.pki.rsa.generateKeyPair(1024);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "0a1b2c";
  cert.validity.notBefore = new Date("2026-01-01T00:00:00Z");
  cert.validity.notAfter = new Date("2027-01-01T00:00:00Z");
  cert.setSubject([
    { name: "commonName", value: "Apple Distribution: Example Corp (ABCDE12345)" },
    { shortName: "OU", value: "ABCDE12345" },
  ]);
  cert.setIssuer([{ name: "commonName", value: "Example Certification Authority" }]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, cert, PASSWORD, { algorithm: "3des" });
  return {
    pem: forge.pki.certificateToPem(cert),
    p12: Buffer.from(forge.asn1.toDer(p12).getBytes(), "binary"),
  };
};

const files = makeSigningFiles();

const CREDENTIALS_JSON = {
  ios: {
    provisioningProfilePath: "app.mobileprovision",
    additionalProvisioningProfiles: [
      { bundleIdentifier: "com.example.app.share", path: "share.mobileprovision" },
    ],
    distributionCertificate: { path: "dist.p12", password: PASSWORD },
  },
  android: {
    keystore: {
      keystorePath: "release.p12",
      keystorePassword: PASSWORD,
      keyAlias: "release",
      keyPassword: PASSWORD,
    },
  },
};

/** An API whose first request fails with `failure`. */
const refusingApi = (failure: Error) =>
  ({ me: { get: () => Effect.fail(failure) } }) as unknown as ApiClient;

/** What `credentials sync push` fails with; `identity` unlocks the vault. */
const pushFailure = (platform: "android" | "ios", api: ApiClient, identity?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const projectRoot = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      path.join(projectRoot, "credentials.json"),
      JSON.stringify(CREDENTIALS_JSON),
    );
    yield* fs.writeFile(path.join(projectRoot, "dist.p12"), files.p12);
    yield* fs.writeFile(path.join(projectRoot, "release.p12"), files.p12);
    yield* fs.writeFileString(path.join(projectRoot, "app.mobileprovision"), "profile");
    yield* fs.writeFileString(path.join(projectRoot, "share.mobileprovision"), "share profile");

    const services = Layer.mergeAll(
      Layer.succeed(ApiClientService, {
        get: Effect.succeed(api),
      } as unknown as typeof ApiClientService.Service),
      Layer.succeed(CliRuntime, {
        cwd: Effect.succeed(projectRoot),
        homeDirectory: Effect.succeed(projectRoot),
        getEnv: (name: string) =>
          Effect.succeed(name === "BETTER_UPDATE_IDENTITY" ? identity : undefined),
      } as unknown as typeof CliRuntime.Service),
      // Stands in for `keytool -list -rfc`.
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, {
        string: () => Effect.succeed(files.pem),
      } as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"]),
      Layer.succeed(IdentityStore, {} as unknown as typeof IdentityStore.Service),
      DeviceUnlockMemoLive,
      makeInteractiveModeLayer(false),
      makeOutputModeLayer(false),
    );
    return yield* runPush({ platform }).pipe(Effect.provide(services), Effect.flip);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe(runPush, () => {
  it.effect.each([{ platform: "ios" as const }, { platform: "android" as const }])(
    "keeps a refused login as it is on $platform, so the login can be offered",
    ({ platform }) =>
      Effect.gen(function* () {
        const refused = new AuthRequiredError({ message: "Your login is no longer valid." });
        expect(yield* pushFailure(platform, refusingApi(refused))).toBe(refused);
      }),
  );

  it.effect.each([
    { platform: "ios" as const, label: "iOS distribution certificate" },
    { platform: "android" as const, label: "Android keystore" },
  ])("names the $label when its upload fails", ({ platform, label }) =>
    Effect.gen(function* () {
      const error = yield* pushFailure(platform, refusingApi(new Error("server unavailable")));
      expect(error).toBeInstanceOf(CredentialsJsonError);
      expect(error.message).toBe(`Failed to upload ${label}: server unavailable`);
    }),
  );

  it.effect("uploads the profile of each app extension too", () =>
    Effect.gen(function* () {
      const vault = yield* makeTestVault;
      const uploads: string[] = [];
      const api = {
        ...vault.api,
        appleDistributionCertificates: { upload: () => Effect.succeed({ id: "cert-1" }) },
        appleProvisioningProfiles: {
          upload: ({ payload }: { readonly payload: { readonly profileBase64: string } }) => {
            uploads.push(Buffer.from(payload.profileBase64, "base64").toString());
            return uploads.length === 1
              ? Effect.succeed({ id: "profile-1" })
              : Effect.fail(new Error("server unavailable"));
          },
        },
      } as unknown as ApiClient;

      const error = yield* pushFailure("ios", api, vault.privateKey);

      expect(uploads).toStrictEqual(["profile", "share profile"]);
      expect(error.message).toBe(
        "Failed to upload iOS provisioning profile for com.example.app.share: server unavailable",
      );
    }),
  );

  it.effect("reports finished uploads instead of a login that would repeat them", () =>
    Effect.gen(function* () {
      const identity = yield* Effect.promise(async () => generateIdentity());
      const wrapped = yield* Effect.promise(async () =>
        wrapVaultKey({ vaultKey: generateVaultKey(), recipient: identity.publicKey }),
      );
      const refused = new AuthRequiredError({ message: "Your login is no longer valid." });
      const api = {
        me: { get: () => Effect.succeed({ activeOrganization: { id: "org-1" } }) },
        userEncryptionKeys: {
          list: () => Effect.succeed({ items: [{ id: "key-1", publicKey: identity.publicKey }] }),
        },
        orgVault: {
          getWrap: () => Effect.succeed({ vaultVersion: 1, wrappedKey: toBase64(wrapped) }),
        },
        appleDistributionCertificates: { upload: () => Effect.succeed({ id: "cert-1" }) },
        appleProvisioningProfiles: { upload: () => Effect.fail(refused) },
      } as unknown as ApiClient;

      const error = yield* pushFailure("ios", api, identity.privateKey);

      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error).toMatchObject({
        failure: refused,
        data: { pushed: 1, items: [{ type: "ios:distribution-certificate", id: "cert-1" }] },
      });
    }),
  );
});
