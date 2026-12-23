import { asRecord, compact, toDbNull, toOptional } from "@better-update/type-guards";
import { Effect } from "effect";

import type { Semaphore } from "effect";

import { readSubmitProfile } from "../lib/eas-json";
import { resolveAndroidSubmitProfile } from "../lib/eas-submit-config";
import { BuildProfileError, InvalidArgumentError, PartialCompletionError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { withOptionalPermit } from "../lib/optional-mutex";
import { printHuman, printHumanKeyValue, printJson } from "../lib/output";
import { OutputMode } from "../lib/output-mode";
import { printWarn } from "../lib/warning-style";
import { validateWhatsNew } from "../lib/whats-new";
import { androidRolloutError, runAndroidGooglePlayUpload } from "./android-play-submit";
import { needsTestFlightConfig } from "./ios-testflight-config";
import { resolveAscUploadCredentials } from "./submit-asc-key";
import {
  createSubmissionViaApi,
  resubmitCommand,
  submittedResult,
  testFlightFailure,
} from "./submit-flow";
import { APPLE_APP_SPECIFIC_PASSWORD_ENV } from "./submit-ios-altool";
import {
  fallbackPasswordAuth,
  hasAppleAppSpecificPassword,
  resolveIosUploadAuth,
  runIosSubmit,
} from "./submit-ios-upload";

import type { BuildProfile, Platform } from "../lib/build-profile";
import type { EasAndroidSubmitProfile, EasIosSubmitProfile } from "../lib/eas-config";
import type { ApiClient } from "../services/api-client";
import type { SubmittedResult } from "./submit-flow";
import type { IosSubmitOutcome } from "./submit-ios-upload";

export interface AutoSubmitInput {
  readonly api: ApiClient;
  readonly projectRoot: string;
  readonly buildId: string;
  /** The artifact just built; it is on disk until the build's scope closes. */
  readonly artifactPath: string;
  /** What the build reports, repeated in a failure: the build itself is done. */
  readonly buildSummary: Readonly<Record<string, string>>;
  readonly projectId: string;
  readonly platform: Platform;
  readonly profileName: string;
  readonly whatToTest?: string;
}

/** The `autoSubmit` entry of the build's `--json` result. */
export type AutoSubmitResult =
  | SubmittedResult
  | { readonly status: "skipped"; readonly reason: string };

/** The upload auth the submit profile and the environment give; an auto-submit never asks for one. */
const configuredIosUploadAuth = (iosProfile: EasIosSubmitProfile | undefined) =>
  resolveIosUploadAuth({
    appleId: iosProfile?.appleId,
    ascApiKeyId: iosProfile?.ascApiKeyId,
    hasAppSpecificPassword: hasAppleAppSpecificPassword(),
  });

/**
 * What App Store Connect would refuse. A profile that is not set up to upload
 * passes: its submit is skipped, and the build itself is fine.
 */
const checkIosAutoSubmit = (
  buildProfile: BuildProfile,
  iosProfile: EasIosSubmitProfile | undefined,
  whatToTest: string | undefined,
) =>
  Effect.gen(function* () {
    if (
      iosProfile?.bundleIdentifier === undefined ||
      configuredIosUploadAuth(iosProfile) === null
    ) {
      return;
    }
    const { ios } = buildProfile;
    const kind = ios?.simulator === true ? "simulator" : (ios?.distribution ?? "app-store");
    if (kind !== "app-store") {
      return yield* new InvalidArgumentError({
        message: `Build profile "${buildProfile.name}" makes an iOS ${kind} build, but App Store Connect takes only an app-store one. Use a store profile, or build without --auto-submit.`,
      });
    }
    const invalidNotes = whatToTest === undefined ? null : validateWhatsNew(whatToTest);
    if (invalidNotes !== null) {
      return yield* new InvalidArgumentError({ message: invalidNotes.message });
    }
  });

/** Submit problems a build cannot fix: check them before the build, not after its upload. */
export const checkAutoSubmit = (params: {
  readonly requested: boolean;
  readonly projectRoot: string;
  readonly platform: Platform;
  readonly buildProfile: BuildProfile;
  readonly submitProfileName: string;
  readonly whatToTest?: string | undefined;
}) =>
  Effect.gen(function* () {
    const { platform, buildProfile } = params;
    if (!params.requested) {
      return;
    }
    if (platform === "android" && buildProfile.android?.format === "apk") {
      return yield* new InvalidArgumentError({
        message: `Build profile "${buildProfile.name}" builds an .apk, but Google Play takes only an .aab. Use a store profile, or build without --auto-submit.`,
      });
    }
    const { ios, android } = yield* readAutoSubmitProfile(params);
    if (platform === "ios") {
      yield* checkIosAutoSubmit(buildProfile, ios, params.whatToTest);
    }
    const rolloutError =
      android === undefined
        ? null
        : androidRolloutError(android.releaseStatus ?? "completed", toDbNull(android.rollout));
    if (rolloutError !== null) {
      return yield* new BuildProfileError({
        message: `Submit profile "${params.submitProfileName}" in eas.json: ${rolloutError}`,
      });
    }
  });

const readAutoSubmitProfile = (params: {
  readonly projectRoot: string;
  readonly platform: Platform;
  readonly submitProfileName: string;
}) =>
  Effect.gen(function* () {
    const profile = yield* readSubmitProfile(params.projectRoot, params.submitProfileName);
    return {
      ios: profile.ios,
      android:
        params.platform === "android"
          ? yield* resolveAndroidSubmitProfile(profile, params.submitProfileName)
          : undefined,
    };
  });

const buildAutoSubmitIosConfig = (
  iosProfile: EasIosSubmitProfile | undefined,
  whatToTest: string | undefined,
) => {
  if (iosProfile?.bundleIdentifier === undefined) {
    return undefined;
  }
  return compact({
    bundleIdentifier: iosProfile.bundleIdentifier,
    appleId: iosProfile.appleId,
    ascAppId: iosProfile.ascAppId,
    appleTeamId: iosProfile.appleTeamId,
    sku: iosProfile.sku,
    language: iosProfile.language,
    companyName: iosProfile.companyName,
    appName: iosProfile.appName,
    groups: iosProfile.groups,
    whatToTest,
  });
};

const buildAutoSubmitAndroidConfig = (androidProfile: EasAndroidSubmitProfile | undefined) => {
  if (androidProfile?.applicationId === undefined) {
    return undefined;
  }
  return compact({
    applicationId: androidProfile.applicationId,
    track: androidProfile.track,
    releaseStatus: androidProfile.releaseStatus,
    changesNotSentForReview: androidProfile.changesNotSentForReview,
    rollout: androidProfile.rollout,
  });
};

/**
 * Run the iOS store upload for an auto-submit (non-interactive: never creates an
 * ASC key). Uploads via the ASC Build Upload API when a key is configured, else
 * `altool`. Returns the submit outcome when the `.ipa` was uploaded (or already
 * on ASC), or the reason it was skipped: no upload auth / ASC key is available.
 */
const autoSubmitIosUpload = (params: {
  readonly api: ApiClient;
  readonly iosProfile: EasIosSubmitProfile | undefined;
  readonly iosConfig: { readonly bundleIdentifier: string };
  readonly artifactPath: string;
  readonly whatToTest: string | undefined;
}) =>
  Effect.gen(function* () {
    const { iosProfile } = params;
    const auth = configuredIosUploadAuth(iosProfile);
    if (auth === null) {
      return `no iOS upload credentials are configured. Set ascApiKeyId in the eas.json submit profile, or appleId there together with ${APPLE_APP_SPECIFIC_PASSWORD_ENV}.`;
    }
    const groups = iosProfile?.groups ?? [];
    const wantsConfig = needsTestFlightConfig({ whatToTest: params.whatToTest, groups });
    const ascCredentials = yield* resolveAscUploadCredentials({
      api: params.api,
      auth,
      ascApiKeyId: iosProfile?.ascApiKeyId,
      wantsConfig,
    });
    let effectiveAuth = auth;
    if (auth.kind === "asc-api-key" && ascCredentials === null) {
      const passwordAuth = fallbackPasswordAuth({
        appleId: iosProfile?.appleId,
        hasAppSpecificPassword: hasAppleAppSpecificPassword(),
      });
      if (passwordAuth === null) {
        return `the App Store Connect API key ${auth.ascApiKeyId} could not be prepared.`;
      }
      yield* printHuman(
        "The ASC API key could not be prepared — falling back to the Apple ID app-specific password upload.",
      );
      effectiveAuth = passwordAuth;
    }
    return yield* runIosSubmit({
      archive: { source: "path", value: params.artifactPath },
      auth: effectiveAuth,
      ascCredentials,
      config: {
        bundleIdentifier: params.iosConfig.bundleIdentifier,
        ascAppId: iosProfile?.ascAppId,
        language: iosProfile?.language,
        whatToTest: params.whatToTest,
        groups,
      },
    });
  });

const skipped = (reason: string) =>
  printWarn(`Auto-submit skipped, nothing was uploaded to a store: ${reason}`).pipe(
    Effect.as({ status: "skipped", reason } as const),
  );

const autoSubmitIos = (
  input: AutoSubmitInput,
  iosProfile: EasIosSubmitProfile | undefined,
  archiveUrl: string,
) =>
  Effect.gen(function* () {
    const iosConfig = buildAutoSubmitIosConfig(iosProfile, input.whatToTest);
    if (iosConfig === undefined) {
      return yield* skipped("set ios.bundleIdentifier in the eas.json submit profile.");
    }
    const outcome: IosSubmitOutcome | string = yield* autoSubmitIosUpload({
      api: input.api,
      iosProfile,
      iosConfig,
      artifactPath: input.artifactPath,
      whatToTest: input.whatToTest,
    });
    if (typeof outcome === "string") {
      return yield* skipped(outcome);
    }
    const submission = yield* createSubmissionViaApi(input.api, {
      projectId: input.projectId,
      platform: "ios",
      profileName: input.profileName,
      archiveSource: "build",
      buildId: input.buildId,
      archiveUrl,
      iosConfig,
      metadataComplete: outcome.metadataApplied,
      buildVersion: toOptional(outcome.buildVersion),
      metadataError: outcome.metadataError,
      resubmitCommand: resubmitCommand(input),
    });
    yield* printHuman(`Submission recorded: ${submission.id}`);
    if (outcome.metadataError !== null) {
      return yield* testFlightFailure({
        error: outcome.metadataError,
        buildId: input.buildId,
        buildVersion: toOptional(outcome.buildVersion),
        submissionId: submission.id,
        resubmitCommand: resubmitCommand(input),
      });
    }
    return submittedResult(submission);
  });

const autoSubmitAndroid = (
  input: AutoSubmitInput,
  androidProfile: EasAndroidSubmitProfile | undefined,
  archiveUrl: string,
) =>
  Effect.gen(function* () {
    const androidConfig = buildAutoSubmitAndroidConfig(androidProfile);
    if (androidConfig === undefined || androidProfile === undefined) {
      return yield* skipped("set android.applicationId in the eas.json submit profile.");
    }
    yield* printHuman("Uploading bundle to Google Play...");
    const { versionCode } = yield* runAndroidGooglePlayUpload({
      api: input.api,
      archive: { source: "path", value: input.artifactPath },
      androidProfile,
      serviceAccountKeyId: androidProfile.serviceAccountKeyId,
    });
    const submission = yield* createSubmissionViaApi(input.api, {
      projectId: input.projectId,
      platform: "android",
      profileName: input.profileName,
      archiveSource: "build",
      buildId: input.buildId,
      archiveUrl,
      androidConfig,
      metadataComplete: true,
      versionCode,
    });
    yield* printHuman(`Submission recorded: ${submission.id}`);
    return submittedResult(submission);
  });

/**
 * The build is stored whatever happens to its submit, so the failure carries
 * the build's own result. Being partial also keeps a refused login from
 * running the whole build again.
 */
const autoSubmitFailure =
  (input: AutoSubmitInput) =>
  (error: unknown): PartialCompletionError => {
    const partial = error instanceof PartialCompletionError ? error : undefined;
    const detail =
      partial?.detail ??
      `Build ${input.buildId} is stored. Submit it with: ${resubmitCommand(input)}`;
    return new PartialCompletionError({
      message: `${formatCause(partial?.failure ?? error)}\n${detail}`,
      failure: partial?.failure ?? error,
      data: { ...input.buildSummary, autoSubmit: { status: "failed", ...asRecord(partial?.data) } },
      detail,
    });
  };

/**
 * Submit a freshly-built artifact to the store using the profile's submit config.
 * Uploads the local file; the submission still records the stored build, and only
 * after the upload succeeds.
 */
export const runAutoSubmit = (input: AutoSubmitInput) =>
  Effect.gen(function* () {
    yield* printHuman(`\nAuto-submitting build ${input.buildId} (profile ${input.profileName})...`);
    const profile = yield* readAutoSubmitProfile({
      projectRoot: input.projectRoot,
      platform: input.platform,
      submitProfileName: input.profileName,
    });
    const { artifactUrl } = yield* input.api.builds.getInstallLink({
      params: { id: input.buildId },
    });
    const result: AutoSubmitResult =
      input.platform === "ios"
        ? yield* autoSubmitIos(input, profile.ios, artifactUrl)
        : yield* autoSubmitAndroid(input, profile.android, artifactUrl);
    return result;
  }).pipe(Effect.mapError(autoSubmitFailure(input)));

/**
 * Report a stored build and, when asked, submit it. `--json` prints one document
 * for the two, so there it waits for the submit.
 */
export const finishStoredBuild = (
  params: Omit<AutoSubmitInput, "buildSummary"> & {
    readonly summary: readonly (readonly [string, string])[];
    readonly autoSubmit: boolean;
    readonly mutex?: Semaphore.Semaphore;
  },
) =>
  Effect.gen(function* () {
    const { summary, autoSubmit, mutex, ...input } = params;
    const buildSummary: Readonly<Record<string, string>> = Object.fromEntries(summary);
    yield* printHuman("");
    yield* printHumanKeyValue(summary);
    // Submits can prompt (ASC key picker, Apple login) — serialize them across
    // parallel platform builds.
    const submitted = autoSubmit
      ? yield* runAutoSubmit({ ...input, buildSummary }).pipe(withOptionalPermit(mutex))
      : undefined;
    if ((yield* OutputMode).json) {
      yield* printJson({ ...buildSummary, ...compact({ autoSubmit: submitted }) });
    }
  });
