/**
 * iOS signing-credential generation on `@expo/apple-utils`, parameterized by the
 * App Store Connect `RequestContext`: a headless JWT `Token` context (built from a
 * vault `.p8` via {@link buildTokenRequestContext}) or an interactive Apple ID
 * cookie session (`AppleAuth.buildRequestContext`). Both drive the same entity
 * managers — apple-utils routes to the public ASC API or the developer portal by
 * which context is supplied. This is the single home for cert/bundle-id/device/
 * profile generation; the JWT REST client it replaced is gone.
 */
import { fromBase64, toBase64 } from "@better-update/encoding";
import { compact, toOptional } from "@better-update/type-guards";
// @expo/apple-utils is ncc-bundled CJS; `import * as` only surfaces `default`/`module.exports`
// via Node ESM's cjs-module-lexer, so the entity managers + enums (Certificate, BundleId,
// Profile, Device, ProfileType, CertificateType, Keys, ...) are read off the default import.
import AppleUtils from "@expo/apple-utils";
import { Data, Effect } from "effect";

import {
  openVaultSessionInteractive,
  sealForUpload,
  toUploadEnvelope,
} from "../application/credential-cipher";
import { ascCertificateTypesOfKind } from "./apple-asc-certificate-types";
import {
  buildTokenRequestContext,
  isCertificateLimitMessage,
  messageOf,
} from "./apple-asc-connect";
import { extractMetadataFromP12, normalizeAppleSerial } from "./apple-cert-to-p12";
import {
  APPLE_CERTIFICATE_TYPE_LABELS,
  iosCertificateNoun,
  iosCertificateTypeFor,
  isMacosCertificateType,
} from "./apple-certificate-type";
import { collectProfileDeviceSet } from "./apple-device-roster";
import { fetchAscCredentials } from "./asc-credentials";
import { rescueUnstoredKey } from "./credential-rescue";
import { CertificateLimitError, computeDeviceRosterHashHex } from "./credentials-generator";
import { autoBindProjectId } from "./project-link";
import { printWarn } from "./warning-style";

import type { ApiClient } from "../services/api-client";
import type { AppleCertificateType } from "./apple-certificate-type";

// Re-exported so Apple-ID-session generators (asc-key, apns, merchant) keep a single
// import site for the shared error helpers.
export { messageOf };

type DistributionType = "APP_STORE" | "AD_HOC" | "DEVELOPMENT" | "ENTERPRISE";

const DISTRIBUTION_TO_PROFILE_TYPE: Record<DistributionType, AppleUtils.ProfileType> = {
  APP_STORE: AppleUtils.ProfileType.IOS_APP_STORE,
  AD_HOC: AppleUtils.ProfileType.IOS_APP_ADHOC,
  DEVELOPMENT: AppleUtils.ProfileType.IOS_APP_DEVELOPMENT,
  ENTERPRISE: AppleUtils.ProfileType.IOS_APP_INHOUSE,
};

export class AppleIdGenerateFailedError extends Data.TaggedError("AppleIdGenerateFailedError")<{
  readonly step: string;
  readonly message: string;
}> {}

export const wrap = <T>(step: string, run: () => Promise<T>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new AppleIdGenerateFailedError({ step, message: messageOf(cause) }),
  });

/**
 * Build a headless ASC `RequestContext` by decrypting a stored ASC `.p8` key.
 * Used by the non-interactive (build/manager) callers that hold an `ascApiKeyId`
 * rather than an Apple ID cookie session.
 */
export const ascKeyRequestContext = (api: ApiClient, ascApiKeyId: string) =>
  fetchAscCredentials(api, ascApiKeyId).pipe(Effect.map(buildTokenRequestContext));

const wrapCertificateCreate = <T>(run: () => Promise<T>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => {
      const message = messageOf(cause);
      if (isCertificateLimitMessage(message)) {
        return new CertificateLimitError({ message });
      }
      return new AppleIdGenerateFailedError({ step: "apple-create-certificate", message });
    },
  });

/**
 * Certificate kinds the CLI can ask Apple to issue. The stored set
 * ({@link AppleCertificateType}) is wider: `DEVELOPER_ID_INSTALLER` has no
 * `@expo/apple-utils` enum member, so it can be uploaded but not generated.
 *
 * The macOS kinds are restricted on Apple's side: only the team's Account
 * Holder may create a Developer ID certificate, so creation can come back as a
 * permissions error for everyone else.
 */
export type GeneratableCertificateType = Extract<
  AppleCertificateType,
  | "IOS_DISTRIBUTION"
  | "IOS_DEVELOPMENT"
  | "MAC_APP_DEVELOPMENT"
  | "MAC_APP_DISTRIBUTION"
  | "MAC_INSTALLER_DISTRIBUTION"
  | "DEVELOPER_ID_APPLICATION"
>;

const CERTIFICATE_TYPE_TO_APPLE: Record<GeneratableCertificateType, AppleUtils.CertificateType> = {
  IOS_DISTRIBUTION: AppleUtils.CertificateType.IOS_DISTRIBUTION,
  IOS_DEVELOPMENT: AppleUtils.CertificateType.IOS_DEVELOPMENT,
  MAC_APP_DEVELOPMENT: AppleUtils.CertificateType.MAC_APP_DEVELOPMENT,
  MAC_APP_DISTRIBUTION: AppleUtils.CertificateType.MAC_APP_DISTRIBUTION,
  MAC_INSTALLER_DISTRIBUTION: AppleUtils.CertificateType.MAC_INSTALLER_DISTRIBUTION,
  DEVELOPER_ID_APPLICATION: AppleUtils.CertificateType.DEVELOPER_ID_APPLICATION,
};

export interface GenerateCertificateInput {
  readonly context: AppleUtils.RequestContext;
  /** Required: a default would quietly issue the wrong kind and use up one of the team's few slots. */
  readonly certificateType: GeneratableCertificateType;
}

export const generateAndUploadDistributionCertificate = (
  api: ApiClient,
  input: GenerateCertificateInput,
) =>
  Effect.gen(function* () {
    // First: a wrong passphrase, or a device outside the vault, must stop here and
    // not after Apple has issued a certificate whose key then has nowhere to go.
    const session = yield* openVaultSessionInteractive(api);
    const result = yield* wrapCertificateCreate(async () =>
      AppleUtils.createCertificateAndP12Async(input.context, {
        certificateType: CERTIFICATE_TYPE_TO_APPLE[input.certificateType],
      }),
    );

    const store = Effect.gen(function* () {
      const metadata = yield* extractMetadataFromP12({
        p12Base64: result.certificateP12,
        password: result.password,
      });
      // Sealed alongside the rest so the certificate kind is authenticated end to
      // end: a server that swapped the type on a download would fail the
      // metadata-consistency check rather than hand a macOS cert to an iOS build.
      const envelopeMetadata = {
        serialNumber: metadata.serialNumber,
        certificateType: metadata.certificateType,
        appleTeamIdentifier: metadata.appleTeamId,
        validFrom: metadata.validFrom,
        validUntil: metadata.validUntil,
      };
      const envelope = yield* sealForUpload({
        session,
        credentialType: "distribution-certificate",
        metadata: envelopeMetadata,
        secret: { p12Base64: result.certificateP12, p12Password: result.password },
      });
      const created = yield* api.appleDistributionCertificates.upload({
        payload: {
          ...toUploadEnvelope(envelope),
          ...envelopeMetadata,
          ...compact({
            appleTeamName: toOptional(metadata.appleTeamName),
            developerIdIdentifier: toOptional(metadata.developerIdIdentifier),
          }),
          ...(yield* autoBindProjectId),
        },
      });
      return { created, metadata };
    });

    const p12Path = `AppleCertificate_${result.certificate.id}.p12`;
    const passwordPath = `${p12Path}.password`;
    const uploadTarget = isMacosCertificateType(input.certificateType)
      ? "--platform macos --type macos-certificate"
      : "--platform ios --type distribution-certificate";
    const { created, metadata } = yield* rescueUnstoredKey(store, {
      created: `${APPLE_CERTIFICATE_TYPE_LABELS[input.certificateType]} certificate ${result.certificate.id}`,
      files: [
        { path: p12Path, content: Buffer.from(result.certificateP12, "base64") },
        { path: passwordPath, content: result.password },
      ],
      reimport: `better-update credentials upload ${uploadTarget} --name "${APPLE_CERTIFICATE_TYPE_LABELS[input.certificateType]}" --file ${p12Path} --password "$(cat ${passwordPath})"`,
      toError: (message) => new AppleIdGenerateFailedError({ step: "store-certificate", message }),
    });

    return {
      id: created.id,
      serialNumber: metadata.serialNumber,
      certificateType: created.certificateType,
      appleTeamId: created.appleTeamId,
      appleTeamIdentifier: metadata.appleTeamId,
      developerPortalIdentifier: result.certificate.id,
    };
  });

export interface DistributionCertificateSummary {
  readonly developerPortalIdentifier: string;
  readonly serialNumber: string;
  readonly displayName: string;
  readonly certificateType: string;
  readonly expirationDate: string;
}

export const listDistributionCerts = (
  ctx: AppleUtils.RequestContext,
  certificateType: GeneratableCertificateType,
) =>
  Effect.gen(function* () {
    const lists = yield* Effect.forEach(
      ascCertificateTypesOfKind(certificateType),
      (type) =>
        wrap("apple-list-certificates", async () =>
          AppleUtils.Certificate.getAsync(ctx, { query: { filter: { certificateType: type } } }),
        ),
      { concurrency: 2 },
    );
    return lists.flat().map(
      (entry) =>
        ({
          developerPortalIdentifier: entry.id,
          serialNumber: entry.attributes.serialNumber,
          displayName: entry.attributes.displayName,
          certificateType: entry.attributes.certificateType,
          expirationDate: entry.attributes.expirationDate,
        }) satisfies DistributionCertificateSummary,
    );
  });

export const revokeDistributionCert = (
  ctx: AppleUtils.RequestContext,
  developerPortalIdentifier: string,
) =>
  wrap("apple-revoke-certificate", async () =>
    AppleUtils.Certificate.deleteAsync(ctx, { id: developerPortalIdentifier }),
  );

/** An existing bundle id of any platform, or a new one registered for `platform`. */
export const findOrCreateBundleId = (
  ctx: AppleUtils.RequestContext,
  bundleIdentifier: string,
  platform: AppleUtils.BundleIdPlatform = AppleUtils.BundleIdPlatform.IOS,
) =>
  Effect.gen(function* () {
    const existing = yield* wrap("apple-find-bundle-id", async () =>
      AppleUtils.BundleId.findAsync(ctx, { identifier: bundleIdentifier }),
    );
    if (existing !== null) {
      return existing.id;
    }
    const created = yield* wrap("apple-create-bundle-id", async () =>
      AppleUtils.BundleId.createAsync(ctx, {
        identifier: bundleIdentifier,
        name: bundleIdentifier,
        platform,
      }),
    );
    return created.id;
  });

/**
 * The App ID of an App Clip. It hangs off the parent app's App ID, which only an
 * Apple ID session can set up; a plain one would take the identifier for good.
 */
const findAppClipBundleId = (ctx: AppleUtils.RequestContext, bundleIdentifier: string) =>
  wrap("apple-find-bundle-id", async () =>
    AppleUtils.BundleId.findAsync(ctx, { identifier: bundleIdentifier }),
  ).pipe(
    Effect.flatMap((existing) =>
      existing === null
        ? Effect.fail(
            new AppleIdGenerateFailedError({
              step: "apple-find-bundle-id",
              message: `App Clip "${bundleIdentifier}" has no App ID yet. Register it under its app with \`better-update credentials bundle-id create --app-clip --identifier ${bundleIdentifier} --parent <app bundle id>\`, then retry`,
            }),
          )
        : Effect.succeed(existing.id),
    ),
  );

/** The App Store Connect id of the certificate with `serialNumber`, searched under `certificateTypes`. */
export const findAscCertificateId = (
  ctx: AppleUtils.RequestContext,
  serialNumber: string,
  certificateTypes: readonly AppleUtils.CertificateType[],
) =>
  Effect.gen(function* () {
    const lists = yield* Effect.forEach(
      certificateTypes,
      (certificateType) =>
        wrap("apple-list-certificates", async () =>
          AppleUtils.Certificate.getAsync(ctx, { query: { filter: { certificateType } } }),
        ),
      { concurrency: 2 },
    );
    const target = normalizeAppleSerial(serialNumber);
    const match = lists
      .flat()
      .find((entry) => normalizeAppleSerial(entry.attributes.serialNumber) === target);
    if (match === undefined) {
      return yield* new AppleIdGenerateFailedError({
        step: "match-apple-certificate",
        message: `Distribution certificate ${serialNumber} not present on Apple Developer Portal; upload or re-generate it`,
      });
    }
    return match.id;
  });

export interface GenerateProvisioningProfileInput {
  readonly context: AppleUtils.RequestContext;
  readonly distributionCertificateId: string;
  readonly bundleIdentifier: string;
  readonly distributionType: DistributionType;
  /** The bundle is an App Clip, whose App ID has to exist already. */
  readonly appClip?: boolean | undefined;
  /**
   * Backend device row ids narrowing the roster (AD_HOC/DEVELOPMENT only).
   * A narrowed profile is stored unmanaged: it deliberately diverges from the
   * team roster, so the server must not flag it stale against the full set.
   */
  readonly deviceIds?: readonly string[];
}

export const generateAndUploadProvisioningProfile = (
  api: ApiClient,
  input: GenerateProvisioningProfileInput,
) =>
  Effect.gen(function* () {
    const ctx = input.context;

    const cert = yield* api.appleDistributionCertificates.list().pipe(
      Effect.map(({ items }) => items.find((item) => item.id === input.distributionCertificateId)),
      Effect.flatMap((match) =>
        match === undefined
          ? Effect.fail(
              new AppleIdGenerateFailedError({
                step: "load-distribution-certificate",
                message: `Distribution certificate ${input.distributionCertificateId} not found`,
              }),
            )
          : Effect.succeed(match),
      ),
    );

    // An iOS profile can only carry an iOS certificate; Apple rejects the pair
    // with an opaque error, so name the mismatch before spending the round trip.
    if (isMacosCertificateType(cert.certificateType)) {
      return yield* new AppleIdGenerateFailedError({
        step: "load-distribution-certificate",
        message: `Certificate ${input.distributionCertificateId} is a macOS ${cert.certificateType} certificate and cannot back an iOS provisioning profile`,
      });
    }

    const neededType = iosCertificateTypeFor(input.distributionType);
    const findCertificate = findAscCertificateId(
      ctx,
      cert.serialNumber,
      ascCertificateTypesOfKind(neededType),
    ).pipe(
      // Checked on a miss, not up front: a certificate stored before its kind was
      // recorded reads as distribution and still works when Apple lists it.
      Effect.catchIf(
        (error) => error.step === "match-apple-certificate" && cert.certificateType !== neededType,
        () =>
          new AppleIdGenerateFailedError({
            step: "match-apple-certificate",
            message: `A ${input.distributionType} profile needs a ${iosCertificateNoun(neededType)}, and certificate ${cert.serialNumber} is stored as ${cert.certificateType}. Pick or generate a ${iosCertificateNoun(neededType)} (\`better-update credentials generate distribution-certificate --type ${neededType === "IOS_DEVELOPMENT" ? "development" : "distribution"}\`).`,
          }),
      ),
    );

    const [certAscId, bundleIdAscId] = yield* Effect.all(
      [
        findCertificate,
        input.appClip === true
          ? findAppClipBundleId(ctx, input.bundleIdentifier)
          : findOrCreateBundleId(ctx, input.bundleIdentifier),
      ],
      { concurrency: 2 },
    );

    const useDevices =
      input.distributionType === "AD_HOC" || input.distributionType === "DEVELOPMENT";
    const deviceSet = useDevices
      ? yield* collectProfileDeviceSet(api, ctx, {
          appleTeamId: cert.appleTeamId,
          deviceIds: input.deviceIds,
        })
      : { attachIds: [], rosterUdids: [], unprovisionable: [] };

    if (useDevices && deviceSet.attachIds.length === 0) {
      return yield* new AppleIdGenerateFailedError({
        step: "collect-devices",
        message: "No registered devices to attach to the provisioning profile",
      });
    }
    if (deviceSet.unprovisionable.length > 0) {
      yield* printWarn(
        `${deviceSet.unprovisionable.length} registered device(s) could not be provisioned (still processing on Apple, rejected, disabled on the Apple portal, or not an iOS-profile class): ${deviceSet.unprovisionable.join(", ")}`,
      );
    }

    const profileName = `${input.bundleIdentifier} ${input.distributionType} ${Date.now()}`;
    const profile = yield* wrap("apple-create-profile", async () =>
      AppleUtils.Profile.createAsync(ctx, {
        bundleId: bundleIdAscId,
        certificates: [certAscId],
        devices: [...deviceSet.attachIds],
        name: profileName,
        profileType: DISTRIBUTION_TO_PROFILE_TYPE[input.distributionType],
      }),
    );

    const { profileContent } = profile.attributes;
    if (profileContent === null) {
      return yield* new AppleIdGenerateFailedError({
        step: "extract-profile-content",
        message: "Apple returned a profile with no content (likely expired/invalid)",
      });
    }
    const profileBase64 = toBase64(fromBase64(profileContent));
    // A hand-picked subset (--device-ids) is not auto-managed: the server's
    // stale check fingerprints the FULL team roster, which a subset profile
    // would mismatch forever. Unmanaged profiles are never flagged stale.
    const isManaged = !useDevices || input.deviceIds === undefined;
    const rosterHash =
      useDevices && isManaged ? computeDeviceRosterHashHex(deviceSet.rosterUdids) : undefined;

    const created = yield* api.appleProvisioningProfiles.upload({
      payload: {
        profileBase64,
        appleDistributionCertificateId: input.distributionCertificateId,
        isManaged,
        ...compact({ deviceRosterHash: rosterHash }),
        ...(yield* autoBindProjectId),
      },
    });

    return {
      id: created.id,
      bundleIdentifier: created.bundleIdentifier,
      distributionType: created.distributionType,
      profileName: created.profileName,
      validUntil: created.validUntil,
      developerPortalIdentifier: created.developerPortalIdentifier,
      /** UDIDs of registered devices the profile does not cover. */
      unprovisionableDevices: deviceSet.unprovisionable,
      /** Raw .mobileprovision bytes (base64) — callers can install without re-downloading. */
      profileBase64,
    };
  });
