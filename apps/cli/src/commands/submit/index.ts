import { compact, toOptional } from "@better-update/type-guards";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import type { BuildWithArtifact } from "@better-update/api";

import { runAndroidGooglePlayUpload } from "../../application/android-play-submit";
import { needsTestFlightConfig } from "../../application/ios-testflight-config";
import { ensureAscAppForSubmit } from "../../application/submit-asc-app";
import {
  ensureAscApiKeyForSubmit,
  resolveAscUploadCredentials,
} from "../../application/submit-asc-key";
import {
  createSubmissionViaApi,
  resubmitCommand,
  submittedResult,
  testFlightFailure,
} from "../../application/submit-flow";
import { APPLE_APP_SPECIFIC_PASSWORD_ENV } from "../../application/submit-ios-altool";
import {
  fallbackPasswordAuth,
  hasAppleAppSpecificPassword,
  resolveIosUploadAuth,
  runIosSubmit,
} from "../../application/submit-ios-upload";
import { readSubmitProfile } from "../../lib/eas-json";
import { resolveAndroidSubmitProfile } from "../../lib/eas-submit-config";
import { InvalidArgumentError, MissingCredentialsError } from "../../lib/exit-codes";
import { readExpoConfig } from "../../lib/expo-config";
import { printHuman } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { CliRuntime } from "../../services/cli-runtime";

import type { IosSubmitOutcome } from "../../application/submit-ios-upload";
import type { EasAndroidSubmitProfile, EasIosSubmitProfile } from "../../lib/eas-config";
import type { ApiClient } from "../../services/api-client";

const PLATFORMS = ["ios", "android"] as const;

/** What App Store Connect and Google Play take; the upload of anything else is refused at its end. */
const STORE_BUILDS = {
  ios: { distribution: "app-store", format: "ipa", label: "app-store build (.ipa)" },
  android: { distribution: "play-store", format: "aab", label: "play-store build (.aab)" },
} as const;

/** The build's archive, or a failure before anything is downloaded. */
const storeBuildArchive = (api: ApiClient, platform: "ios" | "android", build: BuildWithArtifact) =>
  Effect.gen(function* () {
    if (build.platform !== platform) {
      return yield* new InvalidArgumentError({
        message: `Build ${build.id} is a ${build.platform} build; this is a ${platform} submission.`,
      });
    }
    const wanted = STORE_BUILDS[platform];
    if (build.distribution !== wanted.distribution || build.artifact?.format !== wanted.format) {
      return yield* new InvalidArgumentError({
        message: `Build ${build.id} is a ${build.distribution} build (.${build.artifact?.format ?? "unknown"}); an ${platform} submission needs an ${wanted.label}.`,
      });
    }
    const link = yield* api.builds.getInstallLink({ params: { id: build.id } });
    return {
      archiveSource: "build" as const,
      archiveUrl: link.artifactUrl,
      buildId: build.id,
      bundleId: toOptional(build.bundleId),
    };
  });

export const resolveArchive = (
  api: ApiClient,
  projectId: string,
  platform: "ios" | "android",
  args: {
    readonly id: string | undefined;
    readonly path: string | undefined;
    readonly url: string | undefined;
    readonly latest: boolean;
  },
) =>
  Effect.gen(function* () {
    if (args.path !== undefined) {
      return {
        archiveSource: "path" as const,
        archiveUrl: args.path,
        buildId: undefined,
        bundleId: undefined,
      };
    }
    if (args.url !== undefined) {
      return {
        archiveSource: "url" as const,
        archiveUrl: args.url,
        buildId: undefined,
        bundleId: undefined,
      };
    }
    if (args.id !== undefined) {
      const build = yield* api.builds.get({ params: { id: args.id } });
      // The server refuses to record it, but only once the store has the binary.
      if (build.projectId !== projectId) {
        return yield* new InvalidArgumentError({
          message: `Build ${build.id} belongs to another project; run submit from that project.`,
        });
      }
      return yield* storeBuildArchive(api, platform, build);
    }
    if (args.latest) {
      const { items } = yield* api.builds.list({
        query: { projectId, limit: 1, platform: [platform], audience: "store", sort: "-createdAt" },
      });
      const [latest] = items;
      if (latest === undefined) {
        return yield* new InvalidArgumentError({
          message: `No store build found for ${platform}: --latest looks for the newest ${STORE_BUILDS[platform].label}. Build with a store profile, or pass --path or --url.`,
        });
      }
      return yield* storeBuildArchive(api, platform, latest);
    }
    return yield* new InvalidArgumentError({
      message: "No archive to submit. Pass one of --latest, --id, --path, or --url.",
    });
  });

/**
 * The bundle id an iOS submit targets: the submit profile's, else the one the
 * submitted build recorded (`--id` / `--latest`), else the Expo config's
 * `ios.bundleIdentifier` — the same sources `build` and `upload` resolve from.
 */
export const resolveSubmitBundleIdentifier = (params: {
  readonly iosProfile: EasIosSubmitProfile | undefined;
  readonly buildBundleId: string | undefined;
  readonly projectRoot: string;
}) =>
  Effect.gen(function* () {
    const configured = params.iosProfile?.bundleIdentifier ?? params.buildBundleId;
    if (configured !== undefined) {
      return configured;
    }
    const expo = yield* readExpoConfig(params.projectRoot).pipe(Effect.option);
    return expo._tag === "Some" ? expo.value.ios?.bundleIdentifier : undefined;
  });

const buildIosCreatePayload = (
  bundleIdentifier: string,
  iosProfile: EasIosSubmitProfile | undefined,
  whatToTest: string | undefined,
) =>
  compact({
    bundleIdentifier,
    appleId: iosProfile?.appleId,
    ascAppId: iosProfile?.ascAppId,
    appleTeamId: iosProfile?.appleTeamId,
    sku: iosProfile?.sku,
    language: iosProfile?.language,
    companyName: iosProfile?.companyName,
    appName: iosProfile?.appName,
    groups: iosProfile?.groups,
    whatToTest,
  });

const resolveIosCreatePayload = (args: RunArgs) =>
  Effect.gen(function* () {
    const bundleIdentifier = yield* resolveSubmitBundleIdentifier({
      iosProfile: args.iosProfile,
      buildBundleId: args.archive.bundleId,
      projectRoot: args.projectRoot,
    });
    if (bundleIdentifier === undefined) {
      return yield* new InvalidArgumentError({
        message:
          "iOS submit needs a bundle identifier: set ios.bundleIdentifier in the eas.json submit profile or in your Expo config, or submit a build that recorded one (--id / --latest).",
      });
    }
    return buildIosCreatePayload(bundleIdentifier, args.iosProfile, args.whatToTest);
  });

const buildAndroidCreatePayload = (androidProfile: EasAndroidSubmitProfile | undefined) => {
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

export interface RunArgs {
  readonly platform: "ios" | "android";
  readonly profile: string;
  /** Project root holding `eas.json`, for persisting an auto-resolved ASC key. */
  readonly projectRoot: string;
  readonly iosProfile: EasIosSubmitProfile | undefined;
  /** Checked, and only resolved for an Android submit. */
  readonly androidProfile: EasAndroidSubmitProfile | undefined;
  readonly archive: {
    readonly archiveSource: "build" | "path" | "url";
    readonly archiveUrl: string;
    readonly buildId: string | undefined;
    /** Bundle id the submitted build recorded, when it came from `--id` / `--latest`. */
    readonly bundleId: string | undefined;
  };
  readonly whatToTest?: string;
  readonly serviceAccountKeyId?: string;
}

const missingUploadCredentials = (reason: string) =>
  new MissingCredentialsError({
    message: `Nothing was uploaded: ${reason}. Set ascApiKeyId in the eas.json submit profile, or appleId there together with the ${APPLE_APP_SPECIFIC_PASSWORD_ENV} environment variable.`,
    hint: "Create a key with `better-update credentials generate asc-key`, or run `better-update credentials unlock` if the vault is locked.",
  });

/**
 * Run the iOS upload branch: resolve upload auth (stored key, app-specific
 * password, or an interactively-created ASC key), decrypt the `.p8` once,
 * resolve (or create) the ASC app, then upload — via the App Store Connect
 * Build Upload API when an ASC key is available (with progress), else `altool`.
 * Returns the submit outcome (build version + whether metadata was applied);
 * without a usable upload credential it fails, because nothing was uploaded.
 */
const submitIosBranch = (params: {
  readonly api: ApiClient;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly profile: string;
  readonly archive: RunArgs["archive"];
  readonly whatToTest: string | undefined;
  readonly iosProfile: EasIosSubmitProfile | undefined;
  readonly iosConfig: { readonly bundleIdentifier: string };
}) =>
  Effect.gen(function* () {
    const { api, iosProfile, iosConfig } = params;
    // When nothing is configured, reuse a stored ASC key or offer to create one
    // from the Apple ID session (interactive only).
    const auth =
      resolveIosUploadAuth({
        appleId: iosProfile?.appleId,
        ascApiKeyId: iosProfile?.ascApiKeyId,
        hasAppSpecificPassword: hasAppleAppSpecificPassword(),
      }) ??
      (yield* Effect.gen(function* () {
        const resolvedKeyId = yield* ensureAscApiKeyForSubmit({
          api,
          projectRoot: params.projectRoot,
          profileName: params.profile,
        });
        return resolvedKeyId === null
          ? null
          : ({ kind: "asc-api-key", ascApiKeyId: resolvedKeyId } as const);
      }));
    if (auth === null) {
      return yield* missingUploadCredentials(
        `submit profile "${params.profile}" has no App Store Connect credentials`,
      );
    }

    // Decrypt the ASC `.p8` once so the vault is unlocked a single time and the
    // same creds drive both the app lookup and the upload.
    const groups = iosProfile?.groups ?? [];
    const wantsConfig = needsTestFlightConfig({ whatToTest: params.whatToTest, groups });
    const ascCredentials = yield* resolveAscUploadCredentials({
      api,
      auth,
      ascApiKeyId: iosProfile?.ascApiKeyId,
      wantsConfig,
    });
    // An asc-api-key upload cannot proceed without the decrypted .p8 — but a
    // configured app-specific password (the pre-flip winner) still can: degrade
    // to it instead of skipping the upload a previous CLI performed.
    let effectiveAuth = auth;
    if (auth.kind === "asc-api-key" && ascCredentials === null) {
      const passwordAuth = fallbackPasswordAuth({
        appleId: iosProfile?.appleId,
        hasAppSpecificPassword: hasAppleAppSpecificPassword(),
      });
      if (passwordAuth === null) {
        return yield* missingUploadCredentials(
          `the App Store Connect API key ${auth.ascApiKeyId} could not be prepared`,
        );
      }
      yield* printHuman(
        "The ASC API key could not be prepared — falling back to the Apple ID app-specific password upload.",
      );
      effectiveAuth = passwordAuth;
    }

    // Resolve (and, with consent, create) the ASC app: TestFlight config needs
    // it as a target, and the Build Upload API reserve call needs it for every
    // asc-api-key upload. Skipped only when ascAppId is already configured.
    let resolvedAscAppId = iosProfile?.ascAppId;
    if (resolvedAscAppId === undefined && ascCredentials !== null) {
      // Best-effort: the better-update project name pre-fills the create-app prompt
      // for non-Expo projects (no app.json `expo.name` to default from).
      const defaultAppName = yield* api.projects.get({ params: { id: params.projectId } }).pipe(
        Effect.map((project) => project.name),
        Effect.orElseSucceed(() => undefined),
      );
      resolvedAscAppId = toOptional(
        yield* ensureAscAppForSubmit({
          credentials: ascCredentials,
          projectRoot: params.projectRoot,
          profileName: params.profile,
          bundleIdentifier: iosConfig.bundleIdentifier,
          appName: iosProfile?.appName,
          defaultAppName,
          sku: iosProfile?.sku,
          companyName: iosProfile?.companyName,
          primaryLocale: iosProfile?.language,
        }),
      );
    }

    return yield* runIosSubmit({
      archive: { source: params.archive.archiveSource, value: params.archive.archiveUrl },
      auth: effectiveAuth,
      ascCredentials,
      config: {
        bundleIdentifier: iosConfig.bundleIdentifier,
        ascAppId: resolvedAscAppId,
        language: iosProfile?.language,
        whatToTest: params.whatToTest,
        groups,
      },
    });
  });

// Submission runs entirely client-side, so a server record is written only AFTER
// a local upload succeeds — the store is the source of truth, the record is
// history. iOS records even when TestFlight config failed (metadataComplete=false)
// so the dashboard shows the uploaded-but-incomplete build, then re-raises the
// config error; the record is keyed on buildVersion so a re-run updates it.
export const runFlow = (api: ApiClient, projectId: string, args: RunArgs) =>
  Effect.gen(function* () {
    const androidConfig = buildAndroidCreatePayload(args.androidProfile);

    // Resolved only for an iOS submit, so it doubles as the platform check.
    const iosConfig = args.platform === "ios" ? yield* resolveIosCreatePayload(args) : undefined;
    let iosOutcome: IosSubmitOutcome | null = null;
    if (iosConfig !== undefined) {
      iosOutcome = yield* submitIosBranch({
        api,
        projectId,
        projectRoot: args.projectRoot,
        profile: args.profile,
        archive: args.archive,
        whatToTest: args.whatToTest,
        iosProfile: args.iosProfile,
        iosConfig,
      });
    }

    let versionCode: number | undefined = undefined;
    if (args.platform === "android") {
      if (args.androidProfile === undefined) {
        return yield* new InvalidArgumentError({
          message: "Android submit requires an android submit profile in eas.json.",
        });
      }
      yield* printHuman("Uploading bundle to Google Play locally...");
      const serviceAccountKeyId =
        args.serviceAccountKeyId ?? args.androidProfile.serviceAccountKeyId;
      const uploaded = yield* runAndroidGooglePlayUpload({
        api,
        archive: { source: args.archive.archiveSource, value: args.archive.archiveUrl },
        androidProfile: args.androidProfile,
        serviceAccountKeyId,
      });
      ({ versionCode } = uploaded);
    }

    const { buildId } = args.archive;
    const rerun =
      buildId === undefined
        ? undefined
        : resubmitCommand({
            platform: args.platform,
            profileName: args.profile,
            buildId,
            whatToTest: args.whatToTest,
          });
    const submission = yield* createSubmissionViaApi(api, {
      projectId,
      platform: args.platform,
      profileName: args.profile,
      archiveSource: args.archive.archiveSource,
      buildId,
      archiveUrl: args.archive.archiveUrl,
      ...compact({ iosConfig, androidConfig }),
      metadataComplete: iosOutcome === null ? true : iosOutcome.metadataApplied,
      buildVersion: toOptional(iosOutcome?.buildVersion),
      versionCode,
      resubmitCommand: rerun,
      ...compact({ metadataError: iosOutcome?.metadataError }),
    });
    yield* printHuman(`Submission recorded: ${submission.id}`);
    if (iosOutcome?.metadataError) {
      return yield* testFlightFailure({
        error: iosOutcome.metadataError,
        buildId,
        buildVersion: toOptional(iosOutcome.buildVersion),
        submissionId: submission.id,
        resubmitCommand: rerun,
      });
    }
    return submittedResult(submission);
  });

export const submitCommand = Command.make(
  "submit",
  {
    platform: Flag.Literals("platform", [...PLATFORMS]).pipe(
      Flag.withDescription("Target platform"),
    ),
    profile: Flag.String("profile").pipe(
      Flag.withDescription("eas.json submit profile name (default: production)"),
      Flag.withDefault("production"),
    ),
    latest: Flag.Boolean("latest").pipe(
      Flag.withDescription(
        "Submit the latest store build for the platform (app-store .ipa or play-store .aab)",
      ),
      Flag.withDefault(false),
    ),
    id: Flag.String("id").pipe(
      Flag.withDescription("Submit a specific store build by ID"),
      optionalFlag,
    ),
    path: Flag.String("path").pipe(
      Flag.withDescription("Submit a local IPA/AAB at this path (URL or file://)"),
      optionalFlag,
    ),
    url: Flag.String("url").pipe(
      Flag.withDescription("Submit a binary fetched from this URL"),
      optionalFlag,
    ),
    "what-to-test": Flag.String("what-to-test").pipe(
      Flag.withDescription("iOS-only TestFlight changelog ('What to test')"),
      optionalFlag,
    ),
    "service-account-key-id": Flag.String("service-account-key-id").pipe(
      Flag.withDescription(
        "Android-only: better-update saved Google service account key ID (overrides eas.json submit profile)",
      ),
      optionalFlag,
    ),
  },
  Effect.fn(
    function* (args) {
      const { platform } = args;

      const projectId = yield* readProjectId;
      const api = yield* apiClient;
      const runtime = yield* CliRuntime;
      const projectRoot = yield* runtime.cwd;
      const easProfile = yield* readSubmitProfile(projectRoot, args.profile);
      const androidProfile =
        platform === "android"
          ? yield* resolveAndroidSubmitProfile(easProfile, args.profile)
          : undefined;

      const archive = yield* resolveArchive(api, projectId, platform, {
        id: args.id,
        path: args.path,
        url: args.url,
        latest: args.latest,
      });
      return yield* runFlow(api, projectId, {
        platform,
        profile: args.profile,
        projectRoot,
        iosProfile: easProfile.ios,
        androidProfile,
        archive,
        ...compact({
          whatToTest: args["what-to-test"],
          serviceAccountKeyId: args["service-account-key-id"],
        }),
      });
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Submit a build to App Store Connect or Google Play"));
