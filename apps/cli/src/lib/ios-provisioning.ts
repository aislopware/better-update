import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import { FileSystem, Effect } from "effect";

import type { Scope } from "effect";

import { MissingCredentialsError, ProvisioningError } from "./exit-codes";
import { parsePlistXml } from "./plist";
import { profilePlistXml } from "./provisioning-profile-plist";
import { xcodeProfileDirectories } from "./xcode-profile-dirs";

import type { CredentialsSource, IosDistribution } from "./build-profile";
import type { KeychainHandle } from "./ios-keychain";
import type { PlistObject } from "./plist";
import type { DiscoveredTarget } from "./xcode-targets";

// ── pure extraction ───────────────────────────────────────────────

export interface ProvisioningInfo {
  readonly uuid: string;
  readonly name: string;
  readonly teamId: string;
  /** SHA-1 of every certificate the profile lets sign, as `security find-identity` prints it. */
  readonly certificateHashes: readonly string[];
}

const getString = (obj: PlistObject, key: string): string | undefined => {
  const value = obj[key];
  return typeof value === "string" ? value : undefined;
};

const getFirstArrayString = (obj: PlistObject, key: string): string | undefined => {
  const value = obj[key];
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return undefined;
};

const certificateHashes = (obj: PlistObject): readonly string[] => {
  const certificates: unknown = obj["DeveloperCertificates"];
  return (Array.isArray(certificates) ? certificates : []).flatMap((certificate: unknown) =>
    certificate instanceof Uint8Array
      ? [createHash("sha1").update(certificate).digest("hex").toUpperCase()]
      : [],
  );
};

/**
 * Extract `UUID`, `Name`, the first `TeamIdentifier` and the certificates from a
 * profile's XML plist. Returns `ProvisioningError` when any
 * of the first three fields are missing.
 */
export const extractProvisioningInfo = (
  plistXml: string,
): Effect.Effect<ProvisioningInfo, ProvisioningError> =>
  Effect.gen(function* () {
    const parsed: PlistObject = yield* Effect.try({
      try: () => parsePlistXml(plistXml),
      catch: (error) =>
        new ProvisioningError({
          message: `Failed to parse provisioning profile plist: ${error instanceof Error ? error.message : String(error)}`,
        }),
    });

    const uuid = getString(parsed, "UUID");
    const name = getString(parsed, "Name");
    const teamId = getFirstArrayString(parsed, "TeamIdentifier");

    if (!uuid || !name || !teamId) {
      return yield* new ProvisioningError({
        message:
          `Failed to parse provisioning profile: missing ${uuid ? "" : "UUID "}${name ? "" : "Name "}${teamId ? "" : "TeamIdentifier "}`.trim(),
      });
    }

    return { uuid, name, teamId, certificateHashes: certificateHashes(parsed) };
  });

// ── scoped installation ───────────────────────────────────────────

export interface InstallProvisioningProfileOptions {
  readonly profilePath: string;
}

export interface InstalledProvisioning extends ProvisioningInfo {
  readonly installedPath: string;
}

/**
 * Copy a provisioning profile to where Xcode looks for installed ones, for the
 * enclosing scope. Xcode finds profiles by their content, not their file name,
 * so each run installs and removes a copy of its own: a build of the same app
 * that finishes first must not take away the profile this one still needs.
 */
export const installProvisioningProfile = ({
  profilePath,
}: InstallProvisioningProfileOptions): Effect.Effect<
  InstalledProvisioning,
  ProvisioningError,
  FileSystem.FileSystem | Scope.Scope
> =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      const plistXml = yield* fs.readFile(profilePath).pipe(
        Effect.map(profilePlistXml),
        Effect.catch(
          (error) =>
            new ProvisioningError({
              message: `Could not read the provisioning profile ${profilePath}: ${String(error)}`,
            }),
        ),
        Effect.flatMap((xml) =>
          xml === undefined
            ? Effect.fail(
                new ProvisioningError({
                  message: `${profilePath} is not a provisioning profile (no property list in it).`,
                }),
              )
            : Effect.succeed(xml),
        ),
      );

      const info = yield* extractProvisioningInfo(plistXml);
      const targetDir = xcodeProfileDirectories().mobileDevice;
      const installedPath = path.join(targetDir, `${info.uuid}-${randomUUID()}.mobileprovision`);

      yield* fs.makeDirectory(targetDir, { recursive: true }).pipe(
        Effect.catch(
          (error) =>
            new ProvisioningError({
              message: `Failed to create provisioning profiles dir: ${String(error)}`,
            }),
        ),
      );

      yield* fs.copyFile(profilePath, installedPath).pipe(
        Effect.catch(
          (error) =>
            new ProvisioningError({
              message: `Failed to copy provisioning profile into ${installedPath}: ${String(error)}`,
            }),
        ),
      );

      return { ...info, installedPath } satisfies InstalledProvisioning;
    }),
    ({ installedPath }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.remove(installedPath).pipe(Effect.ignore);
      }),
  );

/**
 * Fail when a target's profile does not allow the certificate that is about to
 * sign it. Every target is signed with the main app's certificate, while each
 * bundle keeps a binding of its own, so rebinding one of them can part the two.
 */
export const requireProfileCertificate = (
  installedTargets: readonly {
    readonly target: Pick<DiscoveredTarget, "targetName" | "bundleId">;
    readonly installed: Pick<InstalledProvisioning, "certificateHashes">;
  }[],
  keychain: Pick<KeychainHandle, "signingIdentity" | "signingIdentityHash">,
  build: {
    readonly credentialsSource: CredentialsSource;
    /** Bindings are kept per distribution type, so the way to rebind names it. */
    readonly distribution: IosDistribution;
  },
): Effect.Effect<void, MissingCredentialsError> => {
  const mismatched = installedTargets.filter(
    ({ installed }) =>
      installed.certificateHashes.length > 0 &&
      !installed.certificateHashes.includes(keychain.signingIdentityHash),
  );
  if (mismatched.length === 0) {
    return Effect.void;
  }
  const list = mismatched
    .map(({ target }) => `"${target.targetName}" (${target.bundleId})`)
    .join(", ");
  return Effect.fail(
    new MissingCredentialsError({
      message: `The provisioning profile of ${list} does not include the certificate this build signs with, "${keychain.signingIdentity}" (SHA-1 ${keychain.signingIdentityHash}).`,
      hint:
        build.credentialsSource === "local"
          ? "Point credentials.json at profiles that contain the certificate in ios.distributionCertificate."
          : `Bind every bundle of the app to the same certificate: ${mismatched
              .map(
                ({ target }) =>
                  `\`better-update credentials configure --platform ios --bundle ${target.bundleId} --distribution ${build.distribution} --rebind\``,
              )
              .join(", ")}.`,
    }),
  );
};
