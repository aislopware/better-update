import { Effect } from "effect";

import { wrapUnlessAuthError } from "./auth-errors";
import {
  ascKeyRequestContext,
  generateAndUploadProvisioningProfile,
  messageOf,
} from "./credentials-generator-apple";
import { MissingCredentialsError } from "./exit-codes";
import { printHuman } from "./output";

import type { ApiClient } from "../services/api-client";
import type { IosDistribution } from "./build-profile";

type DistributionType = "APP_STORE" | "AD_HOC" | "DEVELOPMENT" | "ENTERPRISE";

interface AutoProvisionExtensionProfileInput {
  readonly projectId: string;
  readonly bundleIdentifier: string;
  /** An App Clip's App ID hangs off its parent app's, so it is never created here. */
  readonly appClip: boolean;
  readonly distributionType: DistributionType;
  readonly ascApiKeyId: string;
  /** Backend row id of the distribution certificate that signs the main app. */
  readonly distributionCertificateId: string;
  /** Backend row id of the Apple team that owns the cert. */
  readonly appleTeamId: string;
}

interface AutoProvisionedExtensionProfile {
  readonly bundleIdentifier: string;
  readonly profileBase64: string;
  readonly profileUuid: string;
  readonly profileName: string | null;
  /** Backend row id of the newly created AppleProvisioningProfile. */
  readonly appleProvisioningProfileId: string;
  /** Backend row id of the newly created IosBundleConfiguration binding. */
  readonly iosBundleConfigurationId: string;
}

/**
 * Mint a fresh provisioning profile for an extension bundle that has no
 * registered IosBundleConfiguration yet:
 *   1. Generate the profile via Apple ASC (reusing the main app's dist cert).
 *   2. Upload the .mobileprovision bytes to the backend so future resolves work.
 *   3. Create an IosBundleConfiguration binding so the new profile is wired up.
 *
 * Returns the profile bytes in-line so the build can install + sign immediately
 * without a follow-up resolve round-trip.
 */
const autoProvisionExtensionProfile = (api: ApiClient, input: AutoProvisionExtensionProfileInput) =>
  Effect.gen(function* () {
    const context = yield* ascKeyRequestContext(api, input.ascApiKeyId);
    const generated = yield* generateAndUploadProvisioningProfile(api, {
      context,
      distributionCertificateId: input.distributionCertificateId,
      bundleIdentifier: input.bundleIdentifier,
      distributionType: input.distributionType,
      appClip: input.appClip,
    });

    const binding = yield* api.iosBundleConfigurations.create({
      params: { projectId: input.projectId },
      payload: {
        bundleIdentifier: input.bundleIdentifier,
        distributionType: input.distributionType,
        appleTeamId: input.appleTeamId,
        appleDistributionCertificateId: input.distributionCertificateId,
        appleProvisioningProfileId: generated.id,
        ascApiKeyId: input.ascApiKeyId,
      },
    });

    return {
      bundleIdentifier: input.bundleIdentifier,
      profileBase64: generated.profileBase64,
      // developerPortalIdentifier is `string | null` in the schema but is always
      // populated when Apple ASC successfully creates a profile; fall back to
      // the bundle id for filename safety to satisfy the no-?? fallback rule.
      profileUuid: generated.developerPortalIdentifier ?? input.bundleIdentifier,
      profileName: generated.profileName,
      appleProvisioningProfileId: generated.id,
      iosBundleConfigurationId: binding.id,
    } satisfies AutoProvisionedExtensionProfile;
  });

/** Names the distribution: `credentials configure` works on the ad-hoc binding without it. */
const autoProvisionHint = (mainBundleIdentifier: string, distribution: IosDistribution) =>
  `Bind an ASC API key to the main bundle (\`better-update credentials configure --platform ios --bundle ${mainBundleIdentifier} --distribution ${distribution} --bind-asc-key <id>\`); create one with \`credentials generate asc-key\` or import a .p8 with \`credentials upload-asc-key\` first if the team has none. Then rerun the build to auto-provision the extension bundles.`;

/**
 * Provision every bundle of `missing` from what the main app is signed with.
 * Fails before touching Apple when the main app has no App Store Connect key.
 */
export const autoProvisionExtensionProfiles = (
  api: ApiClient,
  params: {
    readonly mainContext: {
      readonly ascApiKeyId: string | null;
      readonly distributionCertificateId: string;
      readonly appleTeamId: string;
    };
    readonly mainBundleIdentifier: string;
    readonly missing: readonly string[];
    /** Those of `missing` that are App Clips. */
    readonly appClips: readonly string[];
    readonly projectId: string;
    readonly distribution: IosDistribution;
    readonly distributionType: DistributionType;
  },
) =>
  Effect.gen(function* () {
    if (params.missing.length === 0) {
      return [];
    }
    const { ascApiKeyId } = params.mainContext;
    const hint = autoProvisionHint(params.mainBundleIdentifier, params.distribution);
    if (ascApiKeyId === null) {
      const list = params.missing.map((id) => `"${id}"`).join(", ");
      return yield* new MissingCredentialsError({
        message: `No iOS bundle configuration for extension bundle(s) ${list}, and no ASC API key is available for this Apple team to auto-provision them.`,
        hint,
      });
    }
    yield* printHuman(
      `Auto-provisioning ${params.missing.length} missing extension profile(s) via Apple ASC...`,
    );
    // One at a time: each run syncs and registers the team's devices first, and
    // two of them doing that for the same new device fail or leave it out.
    // eslint-disable-next-line unicorn/no-array-method-this-argument -- false positive: Effect.forEach(iterable, f) is not Array.prototype.forEach
    return yield* Effect.forEach(params.missing, (bundleIdentifier) =>
      autoProvisionExtensionProfile(api, {
        projectId: params.projectId,
        bundleIdentifier,
        appClip: params.appClips.includes(bundleIdentifier),
        distributionType: params.distributionType,
        ascApiKeyId,
        distributionCertificateId: params.mainContext.distributionCertificateId,
        appleTeamId: params.mainContext.appleTeamId,
      }).pipe(
        Effect.mapError(
          wrapUnlessAuthError(
            (cause) =>
              new MissingCredentialsError({
                message: `Auto-provision failed for "${bundleIdentifier}": ${messageOf(cause)}`,
                hint,
              }),
          ),
        ),
      ),
    );
  });
