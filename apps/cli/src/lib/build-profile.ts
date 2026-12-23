import { compact } from "@better-update/type-guards";
import { Effect } from "effect";

import type { FileSystem } from "effect";

import { readEasJson, resolveEasBuildProfile } from "./eas-config";
import { extractAppVersion, extractBuildNumber, extractRawRuntimeVersion } from "./expo-config";

import type {
  CustomCommandProfile,
  EasAndroidProfile,
  EasBuildProfile,
  EasIosProfile,
} from "./eas-config";
import type { EasDesktopProfile } from "./eas-desktop-config";
import type { EasMacosArtifact } from "./eas-macos-config";
import type { BuildProfileError } from "./exit-codes";
import type { ExpoConfig } from "./expo-config";

export type Platform = "ios" | "android";

export type IosDistribution = "app-store" | "ad-hoc" | "development" | "enterprise";

export type IosAutoIncrement = "buildNumber" | "version";
export type AndroidAutoIncrement = "versionCode" | "version";

/** Metadata overrides read from the profile when native config is unavailable. */
export interface IosMetaOverride {
  readonly bundleIdentifier?: string;
  readonly version?: string;
  readonly buildNumber?: string;
}

export interface IosProfile {
  readonly buildConfiguration?: string;
  readonly distribution: IosDistribution;
  readonly scheme?: string;
  readonly simulator?: boolean;
  readonly autoIncrement?: IosAutoIncrement;
  /** Explicit `.xcworkspace` path (relative to project root). Else auto-discover. */
  readonly workspace?: string;
  /** Explicit `.xcodeproj` path when there is no workspace (pure-native apps). */
  readonly project?: string;
  /** Run `pod install` before xcodebuild. Defaults to true when a Podfile exists. */
  readonly podInstall?: boolean;
  readonly metaOverride?: IosMetaOverride;
}

export type AndroidDistribution = "play-store" | "direct";

export interface AndroidMetaOverride {
  readonly applicationId?: string;
  readonly version?: string;
  readonly versionCode?: string;
}

export interface AndroidProfile {
  readonly buildType?: "debug" | "release";
  readonly format: "apk" | "aab";
  readonly flavor?: string;
  readonly distribution: AndroidDistribution;
  /** `aab` only: attach a universal APK for device installs. Default true. */
  readonly universalApk?: boolean;
  readonly gradleCommand?: string;
  readonly autoIncrement?: AndroidAutoIncrement;
  /** Gradle module that produces the artifact. Default "app". */
  readonly module?: string;
  /** Explicit Gradle task, overrides format/flavor/buildType derivation. */
  readonly gradleTask?: string;
  readonly metaOverride?: AndroidMetaOverride;
}

export interface MacosMetaOverride {
  readonly bundleIdentifier?: string;
  readonly version?: string;
  readonly buildNumber?: string;
}

/** A resolved `macos` profile section; see `EasMacosProfile` for the fields. */
export interface MacosProfile {
  readonly distribution: "developer-id";
  readonly artifact: EasMacosArtifact;
  readonly notarize: boolean;
  readonly notarizeTimeout?: string;
  readonly ascApiKeyId?: string;
  readonly certificateId?: string;
  readonly installerCertificateId?: string;
  readonly universal: boolean;
  readonly buildConfiguration?: string;
  readonly scheme?: string;
  readonly workspace?: string;
  readonly project?: string;
  readonly podInstall?: boolean;
  readonly entitlements?: string;
  readonly metaOverride?: MacosMetaOverride;
}

/**
 * A resolved `windows` / `linux` profile section: what the artifacts cannot
 * say about themselves (see `EasDesktopProfile`). Present when the profile has
 * the section or a `custom.<platform>` command.
 */
export type DesktopProfile = EasDesktopProfile;

export type CredentialsSource = "remote" | "local";

export interface BuildProfile {
  readonly name: string;
  /** eas.json `environment`, or {@link suggestedEnvironment} when the profile sets none. */
  readonly environment: string;
  /** Set when eas.json names no environment and {@link suggestedEnvironment} picked it. */
  readonly environmentSuggested?: true;
  readonly channel?: string;
  readonly env?: Record<string, string>;
  readonly ios?: IosProfile;
  readonly android?: AndroidProfile;
  readonly macos?: MacosProfile;
  readonly windows?: DesktopProfile;
  readonly linux?: DesktopProfile;
  readonly credentialsSource?: CredentialsSource;
  /** Mirror of EAS `developmentClient` — drives Debug/debug variant + dev-client validation. */
  readonly developmentClient?: boolean;
  /** Mirror of EAS `withoutCredentials` — skip credential fetch + signing injection. */
  readonly withoutCredentials?: boolean;
  /** Custom-command escape hatch (per platform) — overrides native build invocation. */
  readonly customCommand?: CustomCommandProfile;
  /**
   * Mobile platforms the profile names (an `ios` / `android` section, the
   * shared `distribution`, `developmentClient`), or both when it names none.
   * Only used to pick a platform when `--platform` is omitted: `ios` and
   * `android` are filled in for every mobile profile, as on EAS, so an explicit
   * `--platform` builds either one.
   */
  readonly declaredPlatforms?: readonly Platform[];
}

export type RawRuntimeVersion = string | { readonly policy: string };

export interface AppMeta {
  readonly bundleId: string | undefined;
  readonly androidPackage: string | undefined;
  readonly appVersion: string | undefined;
  readonly buildNumber: string | undefined;
  readonly rawRuntimeVersion: RawRuntimeVersion | undefined;
}

export interface RuntimeVersionMeta {
  readonly platform: Platform;
  readonly appVersion: string | undefined;
  /** Per-platform native version slot: ios.buildNumber / String(android.versionCode). */
  readonly buildNumber: string | undefined;
  /** `expo.sdkVersion` when present in the resolved config (often undefined). */
  readonly sdkVersion: string | undefined;
  readonly rawRuntimeVersion: RawRuntimeVersion | undefined;
}

const deriveIosDistribution = (eas: EasBuildProfile): IosDistribution => {
  const override = eas.ios?.distribution;
  if (override) {
    return override;
  }
  if (eas.developmentClient === true) {
    return "development";
  }
  if (eas.distribution === "internal") {
    return "ad-hoc";
  }
  // `store` is also EAS's default when the profile sets no `distribution`.
  return "app-store";
};

const deriveAndroidFormat = (eas: EasBuildProfile): "apk" | "aab" => {
  if (eas.android?.format) {
    return eas.android.format;
  }
  if (eas.distribution === "store") {
    return "aab";
  }
  if (eas.distribution === "internal") {
    return "apk";
  }
  if (eas.developmentClient === true) {
    return "apk";
  }
  // EAS default: `distribution: "store"`, built as an app bundle.
  return "aab";
};

const deriveAndroidDistribution = (
  eas: EasBuildProfile,
  format: "apk" | "aab",
): AndroidDistribution => {
  if (eas.android?.distribution) {
    return eas.android.distribution;
  }
  if (format === "aab") {
    return "play-store";
  }
  return "direct";
};

const hasIosIntent = (eas: EasBuildProfile): boolean =>
  eas.ios !== undefined || eas.distribution !== undefined || eas.developmentClient === true;

const hasAndroidIntent = (eas: EasBuildProfile): boolean =>
  eas.android !== undefined || eas.distribution !== undefined || eas.developmentClient === true;

const hasDesktopSection = (eas: EasBuildProfile): boolean =>
  eas.macos !== undefined ||
  eas.windows !== undefined ||
  eas.linux !== undefined ||
  eas.custom?.macos !== undefined ||
  eas.custom?.windows !== undefined ||
  eas.custom?.linux !== undefined;

/**
 * Whether the profile builds iOS / Android at all. EAS treats every build
 * profile as both, defaulting `distribution` to `store`; the one kind of
 * profile that is not a mobile profile here is a desktop-only one (a `macos`,
 * `windows` or `linux` section and nothing mobile).
 */
const isMobileProfile = (eas: EasBuildProfile): boolean =>
  hasIosIntent(eas) ||
  hasAndroidIntent(eas) ||
  eas.custom?.ios !== undefined ||
  eas.custom?.android !== undefined ||
  !hasDesktopSection(eas);

/** See `BuildProfile.declaredPlatforms`. */
const declaredMobilePlatforms = (eas: EasBuildProfile): readonly Platform[] => {
  const declared: readonly Platform[] = [
    ...(hasIosIntent(eas) || eas.custom?.ios !== undefined ? (["ios"] as const) : []),
    ...(hasAndroidIntent(eas) || eas.custom?.android !== undefined ? (["android"] as const) : []),
  ];
  return declared.length === 0 ? ["ios", "android"] : declared;
};

const resolveIosAutoIncrement = (eas: EasBuildProfile): IosAutoIncrement | undefined => {
  const override = eas.ios?.autoIncrement;
  if (override === false) {
    return undefined;
  }
  if (override === true) {
    return "buildNumber";
  }
  if (override === "buildNumber" || override === "version") {
    return override;
  }
  const top = eas.autoIncrement;
  if (top === true || top === "buildNumber") {
    return "buildNumber";
  }
  if (top === "version") {
    return "version";
  }
  return undefined;
};

const resolveAndroidAutoIncrement = (eas: EasBuildProfile): AndroidAutoIncrement | undefined => {
  const override = eas.android?.autoIncrement;
  if (override === false) {
    return undefined;
  }
  if (override === true) {
    return "versionCode";
  }
  if (override === "versionCode" || override === "version") {
    return override;
  }
  const top = eas.autoIncrement;
  if (top === true || top === "versionCode") {
    return "versionCode";
  }
  if (top === "version") {
    return "version";
  }
  return undefined;
};

const toIosProfile = (eas: EasBuildProfile): IosProfile => {
  const distribution = deriveIosDistribution(eas);
  const ios: EasIosProfile = eas.ios ?? {};
  const autoIncrement = resolveIosAutoIncrement(eas);
  // EAS parity: `developmentClient: true` forces Xcode `Debug` configuration
  // (matches eas-build-job/src/ios.ts resolveBuildConfiguration). An explicit
  // ios.buildConfiguration override always wins.
  const buildConfiguration =
    ios.buildConfiguration ?? (eas.developmentClient === true ? "Debug" : undefined);
  const metaOverride = compact({
    bundleIdentifier: ios.bundleIdentifier,
    version: ios.version,
    buildNumber: ios.buildNumber,
  });
  return compact({
    distribution,
    buildConfiguration,
    scheme: ios.scheme,
    simulator: ios.simulator,
    autoIncrement,
    workspace: ios.workspace,
    project: ios.project,
    podInstall: ios.podInstall,
    metaOverride: Object.keys(metaOverride).length === 0 ? undefined : metaOverride,
  });
};

const toAndroidProfile = (eas: EasBuildProfile): AndroidProfile => {
  const format = deriveAndroidFormat(eas);
  const android: EasAndroidProfile = eas.android ?? {};
  const distribution = deriveAndroidDistribution(eas, format);
  const autoIncrement = resolveAndroidAutoIncrement(eas);
  // EAS parity: `developmentClient: true` forces Gradle debug variant (matches
  // eas-build-job/src/android.ts resolveGradleCommand). An explicit
  // android.buildType override always wins.
  const buildType =
    android.buildType ?? (eas.developmentClient === true ? ("debug" as const) : undefined);
  const metaOverride = compact({
    applicationId: android.applicationId,
    version: android.version,
    versionCode: android.versionCode,
  });
  return compact({
    format,
    distribution,
    buildType,
    flavor: android.flavor,
    universalApk: android.universalApk,
    gradleCommand: android.gradleCommand,
    autoIncrement,
    module: android.module,
    gradleTask: android.gradleTask,
    metaOverride: Object.keys(metaOverride).length === 0 ? undefined : metaOverride,
  });
};

/**
 * Only an explicit `macos` section (or a custom macOS command) opts a profile
 * in: the shared `distribution` shorthand means iOS/Android store or internal,
 * neither of which a Developer ID build is.
 */
const toMacosProfile = (eas: EasBuildProfile): MacosProfile | undefined => {
  const macos = eas.macos ?? (eas.custom?.macos === undefined ? undefined : {});
  if (macos === undefined) {
    return undefined;
  }
  const metaOverride = compact({
    bundleIdentifier: macos.bundleIdentifier,
    version: macos.version,
    buildNumber: macos.buildNumber,
  });
  return compact({
    distribution: "developer-id" as const,
    artifact: macos.artifact ?? "dmg",
    notarize: macos.notarize ?? true,
    notarizeTimeout: macos.notarizeTimeout,
    ascApiKeyId: macos.ascApiKeyId,
    certificateId: macos.certificateId,
    installerCertificateId: macos.installerCertificateId,
    universal: macos.universal ?? false,
    // EAS parity with the iOS mapping: a dev-client profile builds Debug.
    buildConfiguration:
      macos.buildConfiguration ?? (eas.developmentClient === true ? "Debug" : undefined),
    scheme: macos.scheme,
    workspace: macos.workspace,
    project: macos.project,
    podInstall: macos.podInstall,
    entitlements: macos.entitlements,
    metaOverride: Object.keys(metaOverride).length === 0 ? undefined : metaOverride,
  });
};

/** Like macOS, only the section itself or a custom command opts a profile in. */
const toDesktopProfile = (
  section: EasDesktopProfile | undefined,
  custom: CustomCommandProfile["windows"],
): DesktopProfile | undefined => section ?? (custom === undefined ? undefined : {});

/**
 * The environment EAS uses for a build profile that sets none (eas-cli
 * `resolveSuggestedEnvironmentForBuildProfileConfiguration`): a store build
 * pulls production, a dev client development, anything else preview. Takes the
 * profile after `extends`; `distribution` defaults to store, as on EAS. The
 * per-platform `ios.distribution` / `android.distribution` do not count.
 */
export const suggestedEnvironment = (
  eas: EasBuildProfile,
): "production" | "development" | "preview" => {
  if ((eas.distribution ?? "store") === "store") {
    return "production";
  }
  return eas.developmentClient === true ? "development" : "preview";
};

export const fromGenericProfile = (eas: EasBuildProfile, profileName: string): BuildProfile => {
  const mobile = isMobileProfile(eas);
  const ios = mobile ? toIosProfile(eas) : undefined;
  const android = mobile ? toAndroidProfile(eas) : undefined;
  const macos = toMacosProfile(eas);
  const windows = toDesktopProfile(eas.windows, eas.custom?.windows);
  const linux = toDesktopProfile(eas.linux, eas.custom?.linux);
  return compact({
    name: profileName,
    environment: eas.environment ?? suggestedEnvironment(eas),
    environmentSuggested: eas.environment === undefined ? (true as const) : undefined,
    channel: eas.channel,
    env: eas.env,
    ios,
    android,
    macos,
    windows,
    linux,
    credentialsSource: eas.credentialsSource,
    developmentClient: eas.developmentClient,
    withoutCredentials: eas.withoutCredentials,
    customCommand: eas.custom,
    declaredPlatforms: mobile ? declaredMobilePlatforms(eas) : undefined,
  });
};

/** Resolve a build profile from `eas.json`'s `build` section (all build systems). */
export const readBuildProfile = (
  projectRoot: string,
  profileName: string,
): Effect.Effect<BuildProfile, BuildProfileError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const config = yield* readEasJson(projectRoot);
    const profile = yield* resolveEasBuildProfile(config, profileName, "eas.json");
    return fromGenericProfile(profile, profileName);
  });

export const readRuntimeVersionMeta = (
  config: ExpoConfig,
  platform: Platform,
): RuntimeVersionMeta => ({
  platform,
  appVersion: extractAppVersion(config, platform),
  buildNumber: extractBuildNumber(config, platform),
  sdkVersion: config.sdkVersion,
  rawRuntimeVersion: extractRawRuntimeVersion(config, platform),
});
