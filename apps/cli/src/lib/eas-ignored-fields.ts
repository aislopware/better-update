import { isRecord } from "@better-update/type-guards";
import { Effect } from "effect";

import { readEasJsonRaw } from "./eas-json";
import { printWarn } from "./warning-style";

/**
 * eas.json settings a build cannot honor, reported instead of dropped.
 *
 * The profile parser (`parseBuildProfile` in eas-config.ts) keeps only the
 * fields it knows, so EAS-only settings (`node`, `bun`, `ios.image`, ...)
 * vanished without a word and a build silently ran with whatever this machine
 * has. Keep the key lists below in step with that parser: a field it learns to
 * read must be added here, or builds will warn about a setting they honor.
 */

/** Top-level build-profile keys the parser reads. */
const KNOWN_PROFILE_KEYS: ReadonlySet<string> = new Set([
  "extends",
  "developmentClient",
  "distribution",
  "channel",
  "environment",
  "env",
  "ios",
  "android",
  "macos",
  "windows",
  "linux",
  "credentialsSource",
  "autoIncrement",
  "withoutCredentials",
  "custom",
]);

/** `ios` section keys the parser reads. */
const KNOWN_IOS_KEYS: ReadonlySet<string> = new Set([
  "distribution",
  "buildConfiguration",
  "scheme",
  "simulator",
  "enterpriseProvisioning",
  "autoIncrement",
  "workspace",
  "project",
  "podInstall",
  "bundleIdentifier",
  "version",
  "buildNumber",
]);

/** `android` section keys the parser reads (`buildType` covers EAS's `apk` / `app-bundle`). */
const KNOWN_ANDROID_KEYS: ReadonlySet<string> = new Set([
  "buildType",
  "flavor",
  "gradleCommand",
  "format",
  "distribution",
  "universalApk",
  "autoIncrement",
  "module",
  "gradleTask",
  "applicationId",
  "version",
  "versionCode",
]);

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
    const profile: unknown = profiles[current];
    if (!isRecord(profile)) {
      break;
    }
    chain.push(profile);
    const next: unknown = profile["extends"];
    current = typeof next === "string" ? next : undefined;
  }
  return chain;
};

const unknownKeys = (
  section: unknown,
  known: ReadonlySet<string>,
  prefix: string,
): readonly string[] =>
  isRecord(section)
    ? Object.keys(section)
        .filter((key) => !known.has(key))
        .map((key) => `${prefix}${key}`)
    : [];

/**
 * Settings in build profile `profileName` (and the profiles it extends), plus
 * `cli.appVersionSource: "remote"`, that a better-update build ignores. Pure.
 *
 * `appVersionSource: "local"` is not reported: reading versions from the local
 * app config is what this CLI always does.
 */
export const findIgnoredEasFields = (
  root: Record<string, unknown>,
  profileName: string,
): readonly IgnoredEasField[] => {
  const profiles = isRecord(root["build"]) ? root["build"] : {};
  const profilePaths = extendsChain(profiles, profileName)
    .flatMap((profile) => [
      unknownKeys(profile, KNOWN_PROFILE_KEYS, ""),
      unknownKeys(profile["ios"], KNOWN_IOS_KEYS, "ios."),
      unknownKeys(profile["android"], KNOWN_ANDROID_KEYS, "android."),
    ])
    .flat();
  const fields = [...new Set(profilePaths)].map((path) => ({
    path,
    hint: hintFor(path.split(".").at(-1) ?? path),
  }));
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
        `eas.json build profile "${profileName}": better-update ignores these EAS settings:`,
        ...ignored.map((field) => `  ${field.path}: ${field.hint}`),
      ].join("\n"),
    );
  });
