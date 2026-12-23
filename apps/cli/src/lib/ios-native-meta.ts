import { compact } from "@better-update/type-guards";
import { Effect } from "effect";

import type { FileSystem } from "effect";

import { readSchemeTargets } from "./ios-scheme-targets";
import { hasBuildVariable, isIosApp, unquote } from "./xcode-targets";

import type { XcodeProjectError } from "./exit-codes";
import type { SchemeTargetsOptions } from "./ios-scheme-targets";

export interface IosNativeMeta {
  readonly bundleId?: string;
  /** `MARKETING_VERSION` — the user-facing version (CFBundleShortVersionString). */
  readonly marketingVersion?: string;
  /** `CURRENT_PROJECT_VERSION` — the build number (CFBundleVersion). */
  readonly currentProjectVersion?: string;
}

/**
 * A build setting that is an unresolved reference (`$(MARKETING_VERSION)`) or a
 * variable interpolation tells us nothing concrete — treat it as absent so the
 * profile `metaOverride` can supply a real value.
 */
const concreteSetting = (raw: unknown): string | undefined => {
  // The `xcode` parser returns unquoted numeric tokens (e.g. `CURRENT_PROJECT_VERSION = 88`)
  // as JS numbers; quoted/string values come back verbatim.
  if (typeof raw === "number") {
    return String(raw);
  }
  if (typeof raw !== "string") {
    return undefined;
  }
  const value = unquote(raw);
  return value.length === 0 || hasBuildVariable(value) ? undefined : value;
};

/**
 * Read app metadata (bundle id, marketing version, build number) of the app a
 * build produces: the same target the build signs as its main one. Used for
 * non-Expo (bare/native) projects where there is no `app.json`. Missing or
 * unresolved settings come back `undefined` so the caller can fall back to
 * profile `metaOverride`.
 */
export const readIosNativeMeta = (
  options: SchemeTargetsOptions,
): Effect.Effect<IosNativeMeta, XcodeProjectError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const { project, mainTarget } = yield* readSchemeTargets(options);
    const configUuid =
      mainTarget !== undefined && isIosApp(mainTarget)
        ? mainTarget.buildConfigurationUuids[0]
        : undefined;
    if (configUuid === undefined) {
      return {};
    }
    const cfg = project.pbxXCBuildConfigurationSection()[configUuid];
    if (cfg === undefined || typeof cfg === "string") {
      return {};
    }
    const settings = cfg.buildSettings;
    return compact({
      bundleId: concreteSetting(settings["PRODUCT_BUNDLE_IDENTIFIER"]),
      marketingVersion: concreteSetting(settings["MARKETING_VERSION"]),
      currentProjectVersion: concreteSetting(settings["CURRENT_PROJECT_VERSION"]),
    });
  });
