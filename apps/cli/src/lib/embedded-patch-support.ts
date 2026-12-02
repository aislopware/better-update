import path from "node:path";

import { asRecord } from "@better-update/type-guards";
import { FileSystem, Effect } from "effect";

import { isNewerVersion } from "./semver-compare";
import { printWarn } from "./warning-style";

import type { Platform } from "./build-profile";
import type { OutputMode } from "./output-mode";

/**
 * First expo-updates release on each SDK line that applies a bsdiff patch
 * against the bundle inside the app binary while the embedded update is the
 * one running (expo/expo#50018, #50019; 58.0.1, backported). Older releases
 * look for the patch base in the updates cache, which holds it only when the
 * binary was built with EX_UPDATES_COPY_EMBEDDED_ASSETS; otherwise the patch
 * fails on the device and it downloads the full bundle instead.
 */
const EMBEDDED_PATCH_BASE_SINCE: Readonly<Record<number, string>> = {
  55: "55.0.31",
  56: "56.0.27",
  57: "57.0.23",
  58: "58.0.1",
};

/** The first SDK line whose expo-updates applies bsdiff patches at all. */
const FIRST_PATCHING_MAJOR = 55;
const LATEST_LISTED_MAJOR = 58;

const majorOf = (version: string): number => Number.parseInt(version, 10);

export type EmbeddedPatchSupport = "supported" | "needs-copy-flag" | "no-patches";

export const embeddedPatchSupport = (version: string): EmbeddedPatchSupport => {
  const major = majorOf(version);
  if (major < FIRST_PATCHING_MAJOR) {
    return "no-patches";
  }
  if (major > LATEST_LISTED_MAJOR) {
    return "supported";
  }
  const since = EMBEDDED_PATCH_BASE_SINCE[major];
  // A prerelease of the fixed version precedes it (55.0.31-rc.0 < 55.0.31);
  // isNewerVersion ignores prerelease tags, so rule it out first.
  const isPrereleaseOfSince = since !== undefined && version.startsWith(`${since}-`);
  return since && !isPrereleaseOfSince && !isNewerVersion(since, version)
    ? "supported"
    : "needs-copy-flag";
};

const COPY_FLAG_HINT =
  'build the binary with EX_UPDATES_COPY_EMBEDDED_ASSETS=1 (iOS: `"updatesCopyEmbeddedAssets": "true"` in ios/Podfile.properties.json; Android: `EX_UPDATES_COPY_EMBEDDED_ASSETS=true` in android/gradle.properties)';

const UPGRADE_HINT = `upgrade expo-updates to ${Object.values(EMBEDDED_PATCH_BASE_SINCE).join(" / ")} or later`;

const FALLBACK_EFFECT =
  "A device still running this binary's embedded bundle then fails the patch and downloads the full bundle (insights count one patch and one full download). The server cannot tell which expo-updates a device runs, so it keeps offering the patch.";

/** The warning for this project, or undefined when the baseline will be patched against. */
export const embeddedPatchWarning = (params: {
  readonly version: string | undefined;
  readonly copiesEmbeddedAssets: boolean;
}): string | undefined => {
  if (params.copiesEmbeddedAssets) {
    return undefined;
  }
  if (params.version === undefined) {
    return `Could not find expo-updates in this project, so whether devices can patch against this baseline is unknown. It works with expo-updates 55.0.31 / 56.0.27 / 57.0.23 / 58.0.1 or later; on older releases, ${COPY_FLAG_HINT}. ${FALLBACK_EFFECT}`;
  }
  const support = embeddedPatchSupport(params.version);
  if (support === "supported") {
    return undefined;
  }
  if (support === "no-patches") {
    return `expo-updates ${params.version} does not apply bsdiff patches, so this baseline is never used (devices download full bundles). Patches need expo-updates 55 or later.`;
  }
  return `expo-updates ${params.version} cannot patch against the embedded bundle unless you ${COPY_FLAG_HINT}. ${FALLBACK_EFFECT} To fix it, ${UPGRADE_HINT}, or set the flag, then rebuild.`;
};

const readFileOption = (filePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(filePath).pipe(
      Effect.option,
      Effect.catchDefect(() => Effect.succeedNone),
    );
    return text._tag === "Some" ? text.value : undefined;
  });

const parseJsonRecord = (text: string | undefined) => {
  if (text === undefined) {
    return undefined;
  }
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
};

/**
 * The installed expo-updates version: the nearest node_modules/expo-updates
 * from the project root upwards (a monorepo hoists it to the workspace root).
 */
export const readExpoUpdatesVersion = (
  projectRoot: string,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const dir = path.resolve(projectRoot);
    const manifest = parseJsonRecord(
      yield* readFileOption(path.join(dir, "node_modules", "expo-updates", "package.json")),
    );
    const version = manifest?.["version"];
    if (typeof version === "string") {
      return version;
    }
    const parent = path.dirname(dir);
    return parent === dir ? undefined : yield* readExpoUpdatesVersion(parent);
  });

/** Groovy's String.toBoolean(), which expo-updates' build.gradle applies to the flag. */
const groovyToBoolean = (value: string) => ["true", "y", "1"].includes(value.trim().toLowerCase());

/** The last `EX_UPDATES_COPY_EMBEDDED_ASSETS=` value in a properties file (the one Gradle keeps). */
const lastGradleProperty = (text: string | undefined) =>
  text
    ?.split(/\r?\n/u)
    .map(
      (line) =>
        /^\s*EX_UPDATES_COPY_EMBEDDED_ASSETS\s*[=:]\s*(?<value>.*)$/u.exec(line)?.groups?.["value"],
    )
    .findLast((value) => value !== undefined);

/**
 * Whether the platform's build turns on EX_UPDATES_COPY_EMBEDDED_ASSETS, read
 * the way expo-updates reads it. `envValue` is this shell's value, standing in
 * for the build's environment. iOS (EXUpdates.podspec, at `pod install`): the
 * env var counts only as exactly `1`, else Podfile.properties.json decides.
 * Android (build.gradle): a set env var decides either way, else the last
 * gradle.properties entry; both through Groovy's toBoolean.
 */
export const readCopiesEmbeddedAssets = (params: {
  readonly projectRoot: string;
  readonly platform: Platform;
  readonly envValue: string | undefined;
}): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (params.platform === "ios") {
      if (params.envValue === "1") {
        return true;
      }
      const properties = parseJsonRecord(
        yield* readFileOption(path.join(params.projectRoot, "ios", "Podfile.properties.json")),
      );
      return properties?.["updatesCopyEmbeddedAssets"] === "true";
    }
    if (params.envValue !== undefined) {
      return groovyToBoolean(params.envValue);
    }
    const property = lastGradleProperty(
      yield* readFileOption(path.join(params.projectRoot, "android", "gradle.properties")),
    );
    return property !== undefined && groovyToBoolean(property);
  });

/**
 * Warn (never block) when devices on this binary cannot apply a patch against
 * the embedded baseline being registered.
 */
export const warnIfEmbeddedPatchUnsupported = (params: {
  readonly projectRoot: string;
  readonly platform: Platform;
  readonly envValue: string | undefined;
}): Effect.Effect<void, never, FileSystem.FileSystem | OutputMode> =>
  Effect.gen(function* () {
    const warning = embeddedPatchWarning({
      version: yield* readExpoUpdatesVersion(params.projectRoot),
      copiesEmbeddedAssets: yield* readCopiesEmbeddedAssets(params),
    });
    if (warning !== undefined) {
      yield* printWarn(warning);
    }
  });
