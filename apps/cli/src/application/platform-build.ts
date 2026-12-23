import { compact } from "@better-update/type-guards";
import { Effect } from "effect";

import type { Semaphore } from "effect";

import { runAndroidBuild } from "../commands/build/android";
import { runIosBuild } from "../commands/build/ios";
import { resolveAndroidStrategy, resolveIosStrategy } from "../lib/build-strategy";
import { materializeEnvFile } from "../lib/env-materialize";
import { BuildProfileError } from "../lib/exit-codes";
import { readGradleConfig, resolveApplicationId } from "../lib/gradle-config";
import { withOptionalPermit } from "../lib/optional-mutex";
import {
  ensureAndroidCredentials,
  ensureIosCredentials,
  makeIosSetupSession,
} from "./credentials-interactive";

import type { BuildTarget } from "../commands/build/reserve-and-upload";
import type { Platform, readBuildProfile } from "../lib/build-profile";
import type { ProjectType } from "../lib/detect-project-type";
import type { readAppMeta } from "../lib/expo-config";
import type { PackageManager } from "../lib/project-staging";
import type { apiClient } from "../services/api-client";

export type AppMeta = Effect.Success<ReturnType<typeof readAppMeta>>;
export type BuildProfile = Effect.Success<ReturnType<typeof readBuildProfile>>;
type ApiClient = Effect.Success<typeof apiClient>;

export interface PlatformBuildInput {
  readonly api: ApiClient;
  readonly platform: Platform;
  readonly profile: BuildProfile;
  readonly projectType: ProjectType;
  readonly appMeta: AppMeta;
  readonly envVars: Record<string, string>;
  /**
   * User-defined env (decrypted remote vars + profile.env), WITHOUT the synthetic
   * BETTER_UPDATE_BUILD_* identity vars. Materialized into `.env` for bare
   * react-native-config builds; see {@link materializeEnvFile}.
   */
  readonly appEnvVars: Record<string, string>;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly tempDir: string;
  /** Package manager of the staged workspace — used to run lifecycle hooks. */
  readonly packageManager: PackageManager;
  /** Channel baked into the native app at prebuild; undefined skips injection. */
  readonly updateChannel: string | undefined;
  readonly freezeCredentials: boolean;
  readonly rawOutput: boolean | undefined;
  /** `--clear-cache`: run Gradle with `--no-build-cache`. */
  readonly clearCache?: boolean;
  /**
   * Serializes interactive credential setup across parallel `--platform all`
   * builds so two fibers never prompt on the same terminal at once.
   */
  readonly mutex?: Semaphore.Semaphore;
}

const runIosPlatformBuild = (input: PlatformBuildInput) =>
  Effect.gen(function* () {
    const { api, appMeta, envVars, profile, projectId, projectRoot, tempDir } = input;
    if (!profile.ios) {
      return yield* new BuildProfileError({
        message: `Profile "${profile.name}" has no ios section.`,
      });
    }
    const iosProfile = profile.ios;
    const iosBundleId = appMeta.bundleId;
    if (!iosBundleId) {
      return yield* new BuildProfileError({
        message: "Missing iOS bundle identifier (set ios.bundleIdentifier or your Expo config).",
      });
    }
    const strategy = resolveIosStrategy(profile, input.projectType);
    const isSimulator = iosProfile.simulator === true;
    const credentialsSource = profile.credentialsSource ?? "remote";
    const setupSession = yield* makeIosSetupSession;
    // Custom builds own their own signing; only the native xcodebuild path needs
    // server-managed credentials pre-ensured here.
    if (strategy !== "custom" && !isSimulator && credentialsSource === "remote") {
      yield* ensureIosCredentials(
        api,
        {
          projectId,
          bundleIdentifier: iosBundleId,
          distribution: iosProfile.distribution,
        },
        { freezeCredentials: input.freezeCredentials, setupSession },
      ).pipe(withOptionalPermit(input.mutex));
    }
    // Non-Expo projects don't regenerate native files, so an explicit eas.json
    // version override would otherwise never reach the binary. Materialize it
    // into the pbxproj during signing. Expo writes versions via prebuild.
    const iosOverride = profile.ios.metaOverride;
    const nativeVersion =
      input.projectType !== "expo" &&
      (iosOverride?.version !== undefined || iosOverride?.buildNumber !== undefined)
        ? compact({
            marketingVersion: appMeta.appVersion,
            currentProjectVersion: appMeta.buildNumber,
          })
        : undefined;
    const build = yield* runIosBuild({
      api,
      tempDir,
      projectRoot,
      iosProfile,
      bundleId: iosBundleId,
      envVars,
      projectId,
      credentialsSource,
      // A simulator app is not signed. Not `developmentClient`, unlike Android:
      // on a device an iOS dev client is signed like any other app.
      skipCredentials: isSimulator || profile.withoutCredentials === true,
      strategy,
      packageManager: input.packageManager,
      rawOutput: input.rawOutput,
      freezeCredentials: input.freezeCredentials,
      setupSession,
      updateChannel: input.updateChannel,
      ...compact({ customCommand: profile.customCommand?.ios, nativeVersion }),
    });
    const target: BuildTarget = isSimulator
      ? { platform: "ios", distribution: "simulator", artifactFormat: "tar.gz" }
      : { platform: "ios", distribution: iosProfile.distribution, artifactFormat: "ipa" };
    // Only an Android App Bundle carries a universal-APK companion; both
    // branches still hand the workflow one result shape.
    return { build: { ...build, installArtifact: undefined }, target, bundleId: iosBundleId };
  });

const runAndroidPlatformBuild = (input: PlatformBuildInput) =>
  Effect.gen(function* () {
    const { api, appMeta, envVars, profile, projectId, projectRoot, tempDir } = input;
    if (!profile.android) {
      return yield* new BuildProfileError({
        message: `Profile "${profile.name}" has no android section.`,
      });
    }
    const androidProfile = profile.android;
    const androidBundleId = appMeta.androidPackage;
    if (!androidBundleId) {
      return yield* new BuildProfileError({
        message: "Missing Android applicationId (set android.applicationId or your Expo config).",
      });
    }
    const strategy = resolveAndroidStrategy(profile, input.projectType);
    const androidOverride = androidProfile.metaOverride;
    // When the committed Gradle config (Groovy only) names a different id, the
    // APK/AAB is built under it, so the credentials must follow it. Prebuild
    // replaces android/ from the Expo config, so what is there now says nothing.
    const gradleConfig =
      strategy === "expo"
        ? undefined
        : yield* readGradleConfig(`${projectRoot}/android`, androidProfile.module);
    const applicationIdentifier = yield* resolveApplicationId({
      override: androidOverride?.applicationId,
      gradleConfig,
      androidPackage: androidBundleId,
    });
    const credentialsSource = profile.credentialsSource ?? "remote";
    // EAS parity: developmentClient=true or withoutCredentials=true skips the
    // server keystore lookup so dev builds work without registering a keystore.
    const skipCredentials =
      profile.developmentClient === true || profile.withoutCredentials === true;
    if (credentialsSource === "remote" && !skipCredentials) {
      yield* ensureAndroidCredentials(
        api,
        { projectId, applicationIdentifier },
        { freezeCredentials: input.freezeCredentials },
      ).pipe(withOptionalPermit(input.mutex));
    }
    // A non-Expo project never regenerates android/, so an explicit eas.json
    // version override is materialized into build.gradle / .env before the Gradle
    // build. Only the overridden fields: the rest already come from those files.
    // Expo writes versions via prebuild.
    const nativeVersion =
      input.projectType !== "expo" &&
      (androidOverride?.version !== undefined || androidOverride?.versionCode !== undefined)
        ? compact({
            versionName: androidOverride.version,
            versionCode: androidOverride.versionCode,
          })
        : undefined;
    const build = yield* runAndroidBuild({
      api,
      tempDir,
      projectRoot,
      androidProfile,
      applicationIdentifier,
      envVars,
      projectId,
      credentialsSource,
      profileName: profile.name,
      skipCredentials,
      strategy,
      packageManager: input.packageManager,
      updateChannel: input.updateChannel,
      noBuildCache: input.clearCache === true,
      ...compact({ customCommand: profile.customCommand?.android, nativeVersion }),
    });
    const target: BuildTarget =
      androidProfile.format === "aab"
        ? { platform: "android", distribution: "play-store", artifactFormat: "aab" }
        : { platform: "android", distribution: "direct", artifactFormat: "apk" };
    return { build, target, bundleId: applicationIdentifier };
  });

// Wrapped in gen so the two platform branches unify into ONE Effect type —
// a bare ternary returns a union of Effects, which breaks generic combinators
// like Effect.result at the call site.
export const runPlatformBuild = (input: PlatformBuildInput) =>
  Effect.gen(function* () {
    // Materialize the decrypted env into `.env` for bare react-native-config
    // builds (which read the FILE, not process.env). Runs before the native build
    // so any eas.json version override applied later (build.gradle / .env) wins on
    // the version keys. No-op for Expo (regenerates native + reads process.env)
    // and for bare projects without react-native-config.
    if (input.projectType !== "expo") {
      yield* materializeEnvFile({
        projectRoot: input.projectRoot,
        envVars: input.appEnvVars,
      });
    }
    return input.platform === "ios"
      ? yield* runIosPlatformBuild(input)
      : yield* runAndroidPlatformBuild(input);
  });
