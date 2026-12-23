import { asVersionSlot } from "@better-update/type-guards";
import { Effect } from "effect";

import { BuildProfileError } from "./exit-codes";
import { writeExpoConfigPatch } from "./expo-config-write";
import { printHuman } from "./output";
import { printWarn } from "./warning-style";

import type { AndroidAutoIncrement, IosAutoIncrement, Platform } from "./build-profile";
import type { ExpoConfig } from "./expo-config";
import type { OutputMode } from "./output-mode";

interface BumpedValues {
  readonly nextBuildNumber?: string;
  readonly nextVersionCode?: number;
  readonly nextVersion?: string;
}

/** What App Store Connect accepts as a CFBundleVersion: `42`, `1.0.42`. */
const BUILD_NUMBER = /^(?<lead>(?:\d+\.){0,2})(?<last>\d+)$/u;

/** Bump the last part only, as EAS does: the store refuses a build number that goes down. */
export const bumpBuildNumber = (
  current: number | string | undefined,
): Effect.Effect<string, BuildProfileError> =>
  Effect.gen(function* () {
    // app.json is hand-written, so `buildNumber` can also be a JSON number.
    const { lead, last } = BUILD_NUMBER.exec(String(asVersionSlot(current ?? "0")))?.groups ?? {};
    if (lead === undefined || last === undefined) {
      return yield* new BuildProfileError({
        message: `Cannot autoIncrement ios.buildNumber: current value "${String(current)}" is not one to three dot-separated integers like "42" or "1.0.42".`,
      });
    }
    return `${lead}${String(BigInt(last) + 1n)}`;
  });

export const bumpVersionCode = (
  current: number | string | undefined,
): Effect.Effect<number, BuildProfileError> =>
  Effect.gen(function* () {
    // app.json is hand-written, so `versionCode` reaches us as an integer or as
    // its string spelling — the same pair `extractBuildNumber` accepts. Report
    // the original on failure, not the normalized NaN.
    const value = current === undefined ? 0 : Number(asVersionSlot(current) ?? Number.NaN);
    if (!Number.isInteger(value) || value < 0) {
      return yield* new BuildProfileError({
        message: `Cannot autoIncrement android.versionCode: current value ${String(current)} is not a non-negative integer.`,
      });
    }
    return value + 1;
  });

const SEMVER_PATCH = /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?<suffix>.*)$/u;

export const bumpVersion = (
  current: string | undefined,
): Effect.Effect<string, BuildProfileError> =>
  Effect.gen(function* () {
    if (current === undefined) {
      return yield* new BuildProfileError({
        message: "Cannot autoIncrement version: no `version` field set in Expo config.",
      });
    }
    const match = SEMVER_PATCH.exec(current);
    if (!match) {
      return yield* new BuildProfileError({
        message: `Cannot autoIncrement version: "${current}" is not a semver string like "1.2.3".`,
      });
    }
    const [, major, minor, patch, suffix] = match;
    const nextPatch = Number.parseInt(patch ?? "0", 10) + 1;
    // eslint-disable-next-line eslint-js/no-restricted-syntax -- regex match groups are typed as `string | undefined` but the pattern guarantees major/minor/patch are captured; suffix is intentionally optional (semver without pre-release)
    return `${major ?? "0"}.${minor ?? "0"}.${String(nextPatch)}${suffix ?? ""}`;
  });

const computeIosBumps = (
  config: ExpoConfig,
  mode: IosAutoIncrement,
): Effect.Effect<BumpedValues, BuildProfileError> =>
  Effect.gen(function* () {
    if (mode === "buildNumber") {
      const next = yield* bumpBuildNumber(config.ios?.buildNumber);
      return { nextBuildNumber: next } as const;
    }
    const nextVersion = yield* bumpVersion(config.version);
    const next = yield* bumpBuildNumber(config.ios?.buildNumber);
    return { nextVersion, nextBuildNumber: next } as const;
  });

const computeAndroidBumps = (
  config: ExpoConfig,
  mode: AndroidAutoIncrement,
): Effect.Effect<BumpedValues, BuildProfileError> =>
  Effect.gen(function* () {
    if (mode === "versionCode") {
      const next = yield* bumpVersionCode(config.android?.versionCode);
      return { nextVersionCode: next } as const;
    }
    const nextVersion = yield* bumpVersion(config.version);
    const next = yield* bumpVersionCode(config.android?.versionCode);
    return { nextVersion, nextVersionCode: next } as const;
  });

const buildPatch = (platform: Platform, bumps: BumpedValues): Record<string, unknown> => {
  const patch: Record<string, unknown> = {};
  if (bumps.nextVersion !== undefined) {
    patch["version"] = bumps.nextVersion;
  }
  if (platform === "ios" && bumps.nextBuildNumber !== undefined) {
    patch["ios"] = { buildNumber: bumps.nextBuildNumber };
  }
  if (platform === "android" && bumps.nextVersionCode !== undefined) {
    patch["android"] = { versionCode: bumps.nextVersionCode };
  }
  return patch;
};

const describeBumps = (platform: Platform, bumps: BumpedValues): string => {
  const parts: string[] = [];
  if (bumps.nextVersion !== undefined) {
    parts.push(`version=${bumps.nextVersion}`);
  }
  if (platform === "ios" && bumps.nextBuildNumber !== undefined) {
    parts.push(`ios.buildNumber=${bumps.nextBuildNumber}`);
  }
  if (platform === "android" && bumps.nextVersionCode !== undefined) {
    parts.push(`android.versionCode=${String(bumps.nextVersionCode)}`);
  }
  return parts.join(", ");
};

export interface ApplyAutoIncrementInput {
  readonly projectRoot: string;
  readonly platform: Platform;
  readonly config: ExpoConfig;
  /** The variables `config` was read with; a dynamic config needs them to be written back. */
  readonly envVars?: Record<string, string>;
  readonly iosMode?: IosAutoIncrement;
  readonly androidMode?: AndroidAutoIncrement;
}

const computeBumps = (
  input: ApplyAutoIncrementInput,
): Effect.Effect<BumpedValues, BuildProfileError> => {
  if (input.platform === "ios") {
    return input.iosMode === undefined
      ? Effect.succeed({} as const satisfies BumpedValues)
      : computeIosBumps(input.config, input.iosMode);
  }
  return input.androidMode === undefined
    ? Effect.succeed({} as const satisfies BumpedValues)
    : computeAndroidBumps(input.config, input.androidMode);
};

const hasAnyBump = (bumps: BumpedValues): boolean =>
  bumps.nextVersion !== undefined ||
  bumps.nextBuildNumber !== undefined ||
  bumps.nextVersionCode !== undefined;

/**
 * Bump `version` / `ios.buildNumber` / `android.versionCode` per the resolved
 * autoIncrement mode, persist via `@expo/config.modifyConfigAsync`, and log a
 * Human-readable summary. No-op when the mode is undefined. Returns the new
 * Bumped values so callers can refresh their in-memory ExpoConfig.
 */
export const applyAutoIncrement = (
  input: ApplyAutoIncrementInput,
): Effect.Effect<BumpedValues, BuildProfileError, OutputMode> =>
  Effect.gen(function* () {
    const bumps = yield* computeBumps(input);
    if (!hasAnyBump(bumps)) {
      return bumps;
    }
    const patch = buildPatch(input.platform, bumps);
    const result = yield* writeExpoConfigPatch(input.projectRoot, patch, input.envVars).pipe(
      Effect.mapError(
        (cause) =>
          new BuildProfileError({
            message: `Failed to persist autoIncrement: ${cause.message}`,
          }),
      ),
    );
    if (result.lostContent !== undefined) {
      yield* printWarn(`autoIncrement: ${result.lostContent}`);
    }
    if (result.type === "warn" && result.configPath === null) {
      yield* printWarn(
        `autoIncrement: dynamic Expo config detected, cannot write back. Update manually: ${describeBumps(input.platform, bumps)}`,
      );
      return bumps;
    }
    yield* printHuman(`autoIncrement: bumped ${describeBumps(input.platform, bumps)}`);
    return bumps;
  });
