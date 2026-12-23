import { DesktopArch } from "@better-update/api";
import { isRecord } from "@better-update/type-guards";
import { Effect, Schema } from "effect";
import { uniqBy } from "es-toolkit";

import { readEasJsonRaw } from "./eas-json";
import { asEnvValue } from "./eas-profile-extends";
import { printWarn } from "./warning-style";

/**
 * eas.json settings a build cannot honor, reported instead of dropped.
 *
 * The profile parser (`parseBuildProfile` in eas-config.ts) keeps only the
 * fields it knows and the values it accepts, so EAS-only settings (`node`,
 * `bun`, `ios.image`, ...) and misspelled values (`distribution: "Internal"`)
 * vanished without a word and a build silently ran with the default. Keep the
 * field lists below in step with that parser: a field or value it learns to
 * read must be added here, or builds will warn about a setting they honor.
 */

interface FieldRule {
  readonly accepts: (value: unknown) => boolean;
  /** What to use instead of a value that is not accepted. */
  readonly allowed: string;
}

type FieldRules = Readonly<Record<string, FieldRule>>;

const STRING: FieldRule = { accepts: (value) => typeof value === "string", allowed: "a string" };
const BOOLEAN: FieldRule = {
  accepts: (value) => typeof value === "boolean",
  allowed: "true or false, without quotes",
};
const VERSION_SLOT: FieldRule = {
  accepts: (value) => typeof value === "string" || typeof value === "number",
  allowed: "a string or a number",
};
const OBJECT: FieldRule = { accepts: isRecord, allowed: "an object" };

const anyOf = new Intl.ListFormat("en", { type: "disjunction" });

const quoted = (values: readonly string[]): readonly string[] =>
  values.map((value) => `"${value}"`);

const oneOf = (...values: readonly string[]): FieldRule => ({
  accepts: (value) => typeof value === "string" && values.includes(value),
  allowed: anyOf.format(quoted(values)),
});

const autoIncrementOf = (...fields: readonly string[]): FieldRule => ({
  accepts: (value) =>
    typeof value === "boolean" || (typeof value === "string" && fields.includes(value)),
  allowed: anyOf.format(["true", "false", ...quoted(fields)]),
});

const isDesktopArch = Schema.is(DesktopArch);

const DESKTOP_ARCHES: FieldRule = {
  accepts: (value) =>
    Array.isArray(value) ? value.length > 0 && value.every(isDesktopArch) : isDesktopArch(value),
  allowed: `${anyOf.format(quoted(DesktopArch.literals))}, alone or in a list`,
};

/** Top-level build-profile fields the parser reads. */
const PROFILE_FIELDS: FieldRules = {
  extends: STRING,
  developmentClient: BOOLEAN,
  distribution: oneOf("internal", "store"),
  channel: STRING,
  environment: STRING,
  env: OBJECT,
  ios: OBJECT,
  android: OBJECT,
  macos: OBJECT,
  windows: OBJECT,
  linux: OBJECT,
  credentialsSource: oneOf("remote", "local"),
  autoIncrement: autoIncrementOf("buildNumber", "versionCode", "version"),
  withoutCredentials: BOOLEAN,
  custom: OBJECT,
};

/** `ios` section fields the parser reads. */
const IOS_FIELDS: FieldRules = {
  distribution: oneOf("app-store", "ad-hoc", "development", "enterprise"),
  buildConfiguration: STRING,
  scheme: STRING,
  simulator: BOOLEAN,
  enterpriseProvisioning: oneOf("adhoc", "universal"),
  autoIncrement: autoIncrementOf("buildNumber", "version"),
  workspace: STRING,
  project: STRING,
  podInstall: BOOLEAN,
  bundleIdentifier: STRING,
  version: STRING,
  buildNumber: VERSION_SLOT,
};

/** `android` section fields the parser reads (`buildType` covers EAS's `apk` / `app-bundle`). */
const ANDROID_FIELDS: FieldRules = {
  buildType: oneOf("debug", "release", "apk", "app-bundle"),
  flavor: STRING,
  gradleCommand: STRING,
  format: oneOf("apk", "aab"),
  distribution: oneOf("play-store", "direct"),
  universalApk: BOOLEAN,
  autoIncrement: autoIncrementOf("versionCode", "version"),
  module: STRING,
  gradleTask: STRING,
  applicationId: STRING,
  version: STRING,
  versionCode: VERSION_SLOT,
};

/** `macos` section fields the parser reads. */
const MACOS_FIELDS: FieldRules = {
  distribution: oneOf("developer-id"),
  workspace: STRING,
  project: STRING,
  scheme: STRING,
  buildConfiguration: STRING,
  podInstall: BOOLEAN,
  artifact: oneOf("dmg", "zip", "pkg", "tar.gz"),
  notarize: BOOLEAN,
  notarizeTimeout: STRING,
  ascApiKeyId: STRING,
  certificateId: STRING,
  installerCertificateId: STRING,
  universal: BOOLEAN,
  entitlements: STRING,
  bundleIdentifier: STRING,
  version: STRING,
  buildNumber: VERSION_SLOT,
};

/** `windows` and `linux` section fields the parser reads. */
const DESKTOP_FIELDS: FieldRules = {
  arch: DESKTOP_ARCHES,
  appName: STRING,
  bundleIdentifier: STRING,
  version: STRING,
  buildNumber: VERSION_SLOT,
  minimumSystemVersion: STRING,
  winSparklePublicKey: STRING,
};

/** `custom` section fields the parser reads, one command per platform. */
const CUSTOM_FIELDS: FieldRules = {
  ios: OBJECT,
  android: OBJECT,
  macos: OBJECT,
  windows: OBJECT,
  linux: OBJECT,
};

/** Fields of one platform's custom command. */
const COMMAND_FIELDS: FieldRules = {
  command: STRING,
  cwd: STRING,
  env: OBJECT,
  artifactPath: STRING,
};

const TOOLCHAIN_KEYS: ReadonlySet<string> = new Set(["node", "bun", "yarn", "pnpm", "corepack"]);
const WORKER_KEYS: ReadonlySet<string> = new Set(["image", "resourceClass"]);

/** Why a key is ignored, by its last path segment. */
const hintFor = (key: string): string => {
  if (TOOLCHAIN_KEYS.has(key)) {
    return "the build uses the tool versions installed on this machine";
  }
  if (WORKER_KEYS.has(key)) {
    return "the build runs on this machine, not on an EAS worker";
  }
  return "not supported by better-update";
};

export interface IgnoredEasField {
  /** Dotted path inside the profile (`bun`, `ios.image`) or the file (`cli.appVersionSource`). */
  readonly path: string;
  readonly hint: string;
}

const MAX_EXTENDS_DEPTH = 10;

/** The profile and the profiles it extends, nearest first; stops at a cycle or a missing name. */
const extendsChain = (
  profiles: Record<string, unknown>,
  profileName: string,
): readonly Record<string, unknown>[] => {
  const chain: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let current: string | undefined = profileName;
  while (current !== undefined && !seen.has(current) && chain.length <= MAX_EXTENDS_DEPTH) {
    seen.add(current);
    const profile = Object.hasOwn(profiles, current) ? profiles[current] : undefined;
    if (!isRecord(profile)) {
      break;
    }
    chain.push(profile);
    const next: unknown = profile["extends"];
    current = typeof next === "string" ? next : undefined;
  }
  return chain;
};

/** `env` entries that reach no build. The value is left out of the hint: it may be a secret. */
const ignoredEnv = (prefix: string, env: unknown): readonly IgnoredEasField[] =>
  isRecord(env)
    ? Object.entries(env)
        .filter(([, value]) => asEnvValue(value) === undefined)
        .map(([key]) => ({
          path: `${prefix}env.${key}`,
          hint: "not a string, true, false or a number that can be read exactly; put the value in quotes",
        }))
    : [];

/** Fields of a section that the parser does not know or whose value it does not accept. */
const ignoredIn = (
  prefix: string,
  section: unknown,
  rules: FieldRules,
  reportUnknown: boolean,
): readonly IgnoredEasField[] =>
  isRecord(section)
    ? Object.entries(section).flatMap(([key, value]) => {
        const path = `${prefix}${key}`;
        const rule = Object.hasOwn(rules, key) ? rules[key] : undefined;
        if (rule === undefined) {
          return reportUnknown ? [{ path, hint: hintFor(key) }] : [];
        }
        return rule.accepts(value)
          ? []
          : [{ path, hint: `${JSON.stringify(value)} is not accepted, use ${rule.allowed}` }];
      })
    : [];

/** The same for the commands of a `custom` section. */
const ignoredInCustom = (custom: unknown): readonly IgnoredEasField[] =>
  isRecord(custom)
    ? [
        ...ignoredIn("custom.", custom, CUSTOM_FIELDS, false),
        ...Object.keys(CUSTOM_FIELDS).flatMap((platform) => {
          const command = custom[platform];
          const prefix = `custom.${platform}.`;
          return [
            ignoredIn(prefix, command, COMMAND_FIELDS, false),
            ignoredEnv(prefix, isRecord(command) ? command["env"] : undefined),
          ].flat();
        }),
      ]
    : [];

/**
 * Settings in build profile `profileName` (and the profiles it extends), plus
 * `cli.appVersionSource: "remote"`, that a better-update build ignores: keys it
 * does not read, and values it does not accept. Pure.
 *
 * `appVersionSource: "local"` is not reported: reading versions from the local
 * app config is what this CLI always does.
 */
export const findIgnoredEasFields = (
  root: Record<string, unknown>,
  profileName: string,
): readonly IgnoredEasField[] => {
  const profiles = isRecord(root["build"]) ? root["build"] : {};
  const inProfiles = extendsChain(profiles, profileName)
    .flatMap((profile) => [
      ignoredIn("", profile, PROFILE_FIELDS, true),
      ignoredEnv("", profile["env"]),
      ignoredIn("ios.", profile["ios"], IOS_FIELDS, true),
      ignoredIn("android.", profile["android"], ANDROID_FIELDS, true),
      // EAS has none of these sections, so there is no EAS-only key to tell about.
      ignoredIn("macos.", profile["macos"], MACOS_FIELDS, false),
      ignoredIn("windows.", profile["windows"], DESKTOP_FIELDS, false),
      ignoredIn("linux.", profile["linux"], DESKTOP_FIELDS, false),
      ignoredInCustom(profile["custom"]),
    ])
    .flat();
  const fields = uniqBy(inProfiles, ({ path }) => path);
  const { cli } = root;
  const remoteVersions = isRecord(cli) && cli["appVersionSource"] === "remote";
  return remoteVersions
    ? [
        ...fields,
        {
          path: "cli.appVersionSource",
          hint: 'versions and build numbers come from the local app config, as with "local"; EAS-managed remote versions are not read',
        },
      ]
    : fields;
};

/** Warn once about {@link findIgnoredEasFields} for the profile being built. */
export const warnIgnoredEasFields = (projectRoot: string, profileName: string) =>
  Effect.gen(function* () {
    const root = yield* readEasJsonRaw(projectRoot);
    const ignored = root === undefined ? [] : findIgnoredEasFields(root, profileName);
    if (ignored.length === 0) {
      return;
    }
    yield* printWarn(
      [
        `eas.json build profile "${profileName}": better-update ignores these settings:`,
        ...ignored.map((field) => `  ${field.path}: ${field.hint}`),
      ].join("\n"),
    );
  });
