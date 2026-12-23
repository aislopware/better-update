import path from "node:path";

import { asRecord, asVersionSlot, compact } from "@better-update/type-guards";
import { FileSystem, Effect } from "effect";
import { Json5 } from "effect/encoding";

import { formatFromEasBuildType } from "./eas-android-format";
import { parseDesktopProfile } from "./eas-desktop-config";
import { parseMacosProfile } from "./eas-macos-config";
import {
  asBooleanValue,
  asEnvValue,
  asStringValue,
  resolveExtendsChain,
  shallowMerge,
  stripExtends,
} from "./eas-profile-extends";
import { parseSubmitProfile } from "./eas-submit-config";
import { BuildProfileError } from "./exit-codes";
import { formatCause } from "./format-error";

import type { EasDesktopProfile } from "./eas-desktop-config";
import type { EasMacosProfile } from "./eas-macos-config";
import type { EasSubmitProfile } from "./eas-submit-config";

export type EasDistribution = "internal" | "store";

export type EasIosDistributionOverride = "app-store" | "ad-hoc" | "development" | "enterprise";

export type EasIosAutoIncrement = boolean | "buildNumber" | "version";
export type EasAndroidAutoIncrement = boolean | "versionCode" | "version";
export type EasAutoIncrement = boolean | "buildNumber" | "versionCode" | "version";

export interface EasIosProfile {
  readonly distribution?: EasIosDistributionOverride;
  readonly buildConfiguration?: string;
  readonly scheme?: string;
  readonly simulator?: boolean;
  readonly enterpriseProvisioning?: "adhoc" | "universal";
  readonly autoIncrement?: EasIosAutoIncrement;
  // ── Generic (non-Expo) iOS fields ──
  /** Explicit `.xcworkspace` path (relative to project root). Else auto-discover. */
  readonly workspace?: string;
  /** Explicit `.xcodeproj` path when there is no workspace (pure-native apps). */
  readonly project?: string;
  /** Run `pod install` before xcodebuild. Defaults to true when a Podfile exists. */
  readonly podInstall?: boolean;
  /** Metadata overrides — fallback when native config can't be read (KMP/custom). */
  readonly bundleIdentifier?: string;
  readonly version?: string;
  readonly buildNumber?: string;
}

export interface EasAndroidProfile {
  readonly buildType?: "debug" | "release";
  readonly flavor?: string;
  readonly gradleCommand?: string;
  readonly format?: "apk" | "aab";
  readonly distribution?: "play-store" | "direct";
  /**
   * For `aab` builds: also produce a device-installable universal APK signed
   * with the same key and attach it to the uploaded build. Defaults to true —
   * set false to skip the extra Gradle assemble step.
   */
  readonly universalApk?: boolean;
  readonly autoIncrement?: EasAndroidAutoIncrement;
  // ── Generic (non-Expo) Android fields ──
  /** Gradle module that produces the artifact. Drives `:<module>:` prefix; default "app". */
  readonly module?: string;
  /** Explicit Gradle task, overrides the format/flavor/buildType derivation. */
  readonly gradleTask?: string;
  /** Metadata overrides — fallback when build.gradle can't be parsed (KMP .kts/custom). */
  readonly applicationId?: string;
  readonly version?: string;
  readonly versionCode?: string;
}

export type EasCredentialsSource = "remote" | "local";

/** A user-supplied build command (custom-command escape hatch) for one platform. */
export interface CustomCommandSpec {
  readonly command: string;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly artifactPath?: string;
}

export interface CustomCommandProfile {
  readonly ios?: CustomCommandSpec;
  readonly android?: CustomCommandSpec;
  readonly macos?: CustomCommandSpec;
  readonly windows?: CustomCommandSpec;
  readonly linux?: CustomCommandSpec;
}

export interface EasBuildProfile {
  readonly extends?: string;
  readonly developmentClient?: boolean;
  readonly distribution?: EasDistribution;
  readonly channel?: string;
  readonly environment?: string;
  readonly env?: Record<string, string>;
  readonly ios?: EasIosProfile;
  readonly android?: EasAndroidProfile;
  readonly macos?: EasMacosProfile;
  readonly windows?: EasDesktopProfile;
  readonly linux?: EasDesktopProfile;
  readonly credentialsSource?: EasCredentialsSource;
  readonly autoIncrement?: EasAutoIncrement;
  readonly withoutCredentials?: boolean;
  /** Custom-command escape hatch — when set for a platform, overrides native build. */
  readonly custom?: CustomCommandProfile;
}

export type {
  EasAndroidSubmitProfile,
  EasIosSubmitProfile,
  EasSubmitProfile,
} from "./eas-submit-config";
export { resolveEasSubmitProfile } from "./eas-submit-config";

export interface EasConfig {
  readonly cli?: { readonly version?: string };
  readonly build?: Record<string, EasBuildProfile>;
  readonly submit?: Record<string, EasSubmitProfile>;
}

const MAX_EXTENDS_DEPTH = 10;

const asEnv = (value: unknown): Record<string, string> | undefined => {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const env = Object.fromEntries(
    Object.entries(record).flatMap(([key, raw]) => {
      const text = asEnvValue(raw);
      return text === undefined ? [] : [[key, text] as const];
    }),
  );
  return Object.keys(env).length === 0 ? undefined : env;
};

const asIosDistribution = (raw: unknown): EasIosDistributionOverride | undefined => {
  const value = asStringValue(raw);
  if (
    value === "app-store" ||
    value === "ad-hoc" ||
    value === "development" ||
    value === "enterprise"
  ) {
    return value;
  }
  return undefined;
};

const asEnterpriseProvisioning = (raw: unknown): "adhoc" | "universal" | undefined => {
  const value = asStringValue(raw);
  return value === "adhoc" || value === "universal" ? value : undefined;
};

const asAndroidBuildType = (raw: unknown): "debug" | "release" | undefined => {
  const value = asStringValue(raw);
  return value === "debug" || value === "release" ? value : undefined;
};

const asAndroidFormat = (raw: unknown): "apk" | "aab" | undefined => {
  const value = asStringValue(raw);
  return value === "apk" || value === "aab" ? value : undefined;
};

const asAndroidDistribution = (raw: unknown): "play-store" | "direct" | undefined => {
  const value = asStringValue(raw);
  return value === "play-store" || value === "direct" ? value : undefined;
};

const asIosAutoIncrement = (raw: unknown): EasIosAutoIncrement | undefined => {
  if (typeof raw === "boolean") {
    return raw;
  }
  const value = asStringValue(raw);
  return value === "buildNumber" || value === "version" ? value : undefined;
};

const asAndroidAutoIncrement = (raw: unknown): EasAndroidAutoIncrement | undefined => {
  if (typeof raw === "boolean") {
    return raw;
  }
  const value = asStringValue(raw);
  return value === "versionCode" || value === "version" ? value : undefined;
};

const asAutoIncrement = (raw: unknown): EasAutoIncrement | undefined => {
  if (typeof raw === "boolean") {
    return raw;
  }
  const value = asStringValue(raw);
  return value === "buildNumber" || value === "versionCode" || value === "version"
    ? value
    : undefined;
};

const asEasDistribution = (raw: unknown): EasDistribution | undefined => {
  const value = asStringValue(raw);
  return value === "internal" || value === "store" ? value : undefined;
};

const asCredentialsSource = (raw: unknown): EasCredentialsSource | undefined => {
  const value = asStringValue(raw);
  return value === "remote" || value === "local" ? value : undefined;
};

const parseIosProfile = (raw: unknown): EasIosProfile | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const distribution = asIosDistribution(record["distribution"]);
  const buildConfiguration = asStringValue(record["buildConfiguration"]);
  const scheme = asStringValue(record["scheme"]);
  const simulator = asBooleanValue(record["simulator"]);
  const enterpriseProvisioning = asEnterpriseProvisioning(record["enterpriseProvisioning"]);
  const autoIncrement = asIosAutoIncrement(record["autoIncrement"]);
  const workspace = asStringValue(record["workspace"]);
  const project = asStringValue(record["project"]);
  const podInstall = asBooleanValue(record["podInstall"]);
  const bundleIdentifier = asStringValue(record["bundleIdentifier"]);
  const version = asStringValue(record["version"]);
  const buildNumber = asVersionSlot(record["buildNumber"]);
  return compact({
    distribution,
    buildConfiguration,
    scheme,
    simulator,
    enterpriseProvisioning,
    autoIncrement,
    workspace,
    project,
    podInstall,
    bundleIdentifier,
    version,
    buildNumber,
  });
};

const parseAndroidProfile = (raw: unknown): EasAndroidProfile | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const buildType = asAndroidBuildType(record["buildType"]);
  const flavor = asStringValue(record["flavor"]);
  const gradleCommand = asStringValue(record["gradleCommand"]);
  const format = asAndroidFormat(record["format"]) ?? formatFromEasBuildType(record["buildType"]);
  const distribution = asAndroidDistribution(record["distribution"]);
  const universalApk = asBooleanValue(record["universalApk"]);
  const autoIncrement = asAndroidAutoIncrement(record["autoIncrement"]);
  const module = asStringValue(record["module"]);
  const gradleTask = asStringValue(record["gradleTask"]);
  const applicationId = asStringValue(record["applicationId"]);
  const version = asStringValue(record["version"]);
  const versionCode = asVersionSlot(record["versionCode"]);
  return compact({
    buildType,
    flavor,
    gradleCommand,
    format,
    distribution,
    universalApk,
    autoIncrement,
    module,
    gradleTask,
    applicationId,
    version,
    versionCode,
  });
};

const parseCustomCommandSpec = (raw: unknown): CustomCommandSpec | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const command = asStringValue(record["command"]);
  if (command === undefined) {
    return undefined;
  }
  const cwd = asStringValue(record["cwd"]);
  const env = asEnv(record["env"]);
  const artifactPath = asStringValue(record["artifactPath"]);
  return compact({ command, cwd, env, artifactPath });
};

const parseCustomCommandProfile = (raw: unknown): CustomCommandProfile | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const ios = parseCustomCommandSpec(record["ios"]);
  const android = parseCustomCommandSpec(record["android"]);
  const macos = parseCustomCommandSpec(record["macos"]);
  const windows = parseCustomCommandSpec(record["windows"]);
  const linux = parseCustomCommandSpec(record["linux"]);
  const result = compact({ ios, android, macos, windows, linux });
  return Object.keys(result).length === 0 ? undefined : result;
};

export const parseBuildProfile = (raw: unknown): EasBuildProfile | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const extendsName = asStringValue(record["extends"]);
  const developmentClient = asBooleanValue(record["developmentClient"]);
  const distribution = asEasDistribution(record["distribution"]);
  const channel = asStringValue(record["channel"]);
  const environment = asStringValue(record["environment"]);
  const env = asEnv(record["env"]);
  const ios = parseIosProfile(record["ios"]);
  const android = parseAndroidProfile(record["android"]);
  const macos = parseMacosProfile(record["macos"]);
  const windows = parseDesktopProfile(record["windows"]);
  const linux = parseDesktopProfile(record["linux"]);
  const credentialsSource = asCredentialsSource(record["credentialsSource"]);
  const autoIncrement = asAutoIncrement(record["autoIncrement"]);
  const withoutCredentials = asBooleanValue(record["withoutCredentials"]);
  const custom = parseCustomCommandProfile(record["custom"]);
  return compact({
    extends: extendsName,
    developmentClient,
    distribution,
    channel,
    environment,
    env,
    ios,
    android,
    macos,
    windows,
    linux,
    credentialsSource,
    autoIncrement,
    withoutCredentials,
    custom,
  });
};

/** The usable profiles of a section, or `undefined` when the section is not an object. */
const parseProfiles = <Profile>(
  raw: unknown,
  parseProfile: (value: unknown) => Profile | undefined,
): Record<string, Profile> | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  // Not by assignment: a profile called `__proto__` would replace the map's prototype.
  return Object.fromEntries(
    Object.entries(record).flatMap(([name, value]) => {
      const profile = parseProfile(value);
      return profile === undefined ? [] : [[name, profile] as const];
    }),
  );
};

/**
 * Parse an already-decoded JSON object into an {@link EasConfig}. Shared by the
 * `eas.json` reader and any legacy build-config reader — both hold
 * the same `build`/`submit`/`cli` shape, only the source file differs. Each
 * section stands alone: a project that only submits has no `build`.
 */
export const parseConfigFromRecord = (root: Record<string, unknown>): EasConfig => {
  const submit = parseProfiles(root["submit"], parseSubmitProfile);
  return compact({
    cli: asRecord(root["cli"]) ? parseCli(root["cli"]) : undefined,
    build: parseProfiles(root["build"], parseBuildProfile),
    submit: submit === undefined || Object.keys(submit).length === 0 ? undefined : submit,
  });
};

export const parseEasConfig = (text: string): Effect.Effect<EasConfig, BuildProfileError> =>
  Effect.gen(function* () {
    // JSON5, as EAS reads it: comments and trailing commas are allowed.
    const parsed = yield* Effect.fromResult(Json5.parse(text)).pipe(
      Effect.mapError(
        (cause) =>
          new BuildProfileError({
            message: `eas.json is not valid JSON: ${formatCause(cause)}`,
          }),
      ),
    );
    const root = asRecord(parsed);
    if (!root) {
      return yield* new BuildProfileError({
        message: "eas.json must be a JSON object at the top level.",
      });
    }
    return parseConfigFromRecord(root);
  });

const parseCli = (raw: unknown): { readonly version?: string } => {
  const record = asRecord(raw);
  if (!record) {
    return {};
  }
  const version = asStringValue(record["version"]);
  return compact({ version });
};

export const easJsonPath = (projectRoot: string): string => path.join(projectRoot, "eas.json");

export const readEasJson = (
  projectRoot: string,
): Effect.Effect<EasConfig, BuildProfileError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const filePath = easJsonPath(projectRoot);
    const text = yield* fs.readFileString(filePath).pipe(
      Effect.mapError(
        (cause) =>
          new BuildProfileError({
            message:
              // v4 wraps platform failures in a single `PlatformError` whose
              // `reason` carries the normalized tag v3 kept on `.reason`.
              cause.reason._tag === "NotFound"
                ? `No eas.json found at ${filePath}. Create one with a "build" section.`
                : `Failed to read eas.json: ${cause.message}`,
          }),
      ),
    );
    return yield* parseEasConfig(text);
  });

const mergeCustom = (
  base: CustomCommandProfile | undefined,
  overlay: CustomCommandProfile | undefined,
): CustomCommandProfile | undefined => {
  const merged = shallowMerge(base, overlay);
  return merged === undefined || Object.keys(merged).length === 0 ? undefined : merged;
};

const mergeProfile = (base: EasBuildProfile, overlay: EasBuildProfile): EasBuildProfile => {
  const ios = shallowMerge(base.ios, overlay.ios);
  const android = shallowMerge(base.android, overlay.android);
  const macos = shallowMerge(base.macos, overlay.macos);
  const windows = shallowMerge(base.windows, overlay.windows);
  const linux = shallowMerge(base.linux, overlay.linux);
  const env = shallowMerge(base.env, overlay.env);
  const custom = mergeCustom(base.custom, overlay.custom);
  const developmentClient = overlay.developmentClient ?? base.developmentClient;
  const distribution = overlay.distribution ?? base.distribution;
  const channel = overlay.channel ?? base.channel;
  const environment = overlay.environment ?? base.environment;
  const credentialsSource = overlay.credentialsSource ?? base.credentialsSource;
  const autoIncrement = overlay.autoIncrement ?? base.autoIncrement;
  const withoutCredentials = overlay.withoutCredentials ?? base.withoutCredentials;
  return compact({
    extends: overlay.extends,
    developmentClient,
    distribution,
    channel,
    environment,
    env,
    ios,
    android,
    macos,
    windows,
    linux,
    credentialsSource,
    autoIncrement,
    withoutCredentials,
    custom,
  });
};

export const resolveEasBuildProfile = (
  config: EasConfig,
  profileName: string,
  sourceLabel = "eas.json",
): Effect.Effect<EasBuildProfile, BuildProfileError> =>
  Effect.gen(function* () {
    const profiles = config.build;
    if (!profiles) {
      return yield* new BuildProfileError({
        message: `${sourceLabel} has no "build" section. Add at least one profile.`,
      });
    }
    const chain = yield* resolveExtendsChain({
      profiles,
      profileName,
      label: "build",
      maxDepth: MAX_EXTENDS_DEPTH,
      sourceLabel,
      makeError: (message) => new BuildProfileError({ message }),
    });
    const merged = chain.reduce<EasBuildProfile>(
      (acc, next, index) => (index === 0 ? next : mergeProfile(acc, next)),
      {},
    );
    return stripExtends(merged);
  });
