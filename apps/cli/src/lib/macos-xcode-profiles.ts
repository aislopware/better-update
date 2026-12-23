/**
 * Developer ID provisioning profiles for an Xcode build. Xcode refuses to
 * archive a target whose entitlements need a profile unless one is selected,
 * so before archiving the build learns each target's bundle id and
 * entitlements from `xcodebuild -showBuildSettings`, installs the profiles
 * where Xcode looks for them, and selects them per target in the (staged)
 * project — a command-line `PROVISIONING_PROFILE_SPECIFIER` would apply one
 * profile to every target.
 */
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

import { Effect, Option } from "effect";
import { uniqBy } from "es-toolkit";

import { XcodeProjectError } from "./exit-codes";
import { applyTargetSigning } from "./ios-codesign-pbxproj";
import { entitlementsNeedingProfile } from "./macos-code-inspect";
import { parsePlist } from "./plist";
import { xcodeProfileDirectories } from "./xcode-profile-dirs";
import { showBuildSettings } from "./xcode-show-settings";
import { dependentTargets, MACOS_FILTERS } from "./xcode-target-graph";
import { discoverTargetConfigurations, locateXcodeProject, parseProject } from "./xcode-targets";

import type { ProfileNeed, ResolvedProfile } from "../application/macos-provisioning";
import type { PlistObject } from "./plist";
import type { TargetSettings } from "./xcode-show-settings";

export interface XcodeTarget {
  readonly targetName: string;
  readonly bundleId: string;
  /** The target's entitlements as written in its `CODE_SIGN_ENTITLEMENTS` file. */
  readonly entitlements: PlistObject | undefined;
}

const stringSetting = (settings: Record<string, unknown>, key: string): string | undefined => {
  const value = settings[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

const readEntitlementsFile = (filePath: string) =>
  Effect.promise(async () => {
    try {
      return parsePlist(await readFile(filePath));
    } catch {
      return undefined;
    }
  });

/** Bundle-producing targets (apps, extensions, XPC services) that can carry a profile. */
const BUNDLE_WRAPPERS = new Set(["app", "appex", "xpc", "systemextension"]);

/** The product types behind {@link BUNDLE_WRAPPERS} on macOS. */
const MACOS_PRODUCT_TYPES: ReadonlySet<string> = new Set([
  "com.apple.product-type.application",
  "com.apple.product-type.app-extension",
  "com.apple.product-type.extensionkit-extension",
  "com.apple.product-type.system-extension",
  "com.apple.product-type.xpc-service",
]);

/** Settings of the targets the scheme's own depend on or embed, which the scheme query omits. */
const readDependentSettings = (
  params: ReadXcodeTargetsOptions,
  schemeTargets: ReadonlySet<string>,
) =>
  Effect.gen(function* () {
    // A workspace may keep its projects elsewhere; its scheme is then all there is to read.
    const located = yield* locateXcodeProject({
      iosDir: params.projectDir,
      projectPath: params.projectPath,
    }).pipe(
      Effect.flatMap((projectPath) =>
        parseProject(path.join(projectPath, "project.pbxproj")).pipe(
          Effect.map((project) => ({ project, projectPath })),
        ),
      ),
      Effect.option,
    );
    if (Option.isNone(located)) {
      return [];
    }
    const { project, projectPath } = located.value;
    const names = dependentTargets(project, schemeTargets, MACOS_PRODUCT_TYPES, MACOS_FILTERS);
    if (names.length === 0) {
      return [];
    }
    const settings = yield* showBuildSettings(
      [
        "-project",
        projectPath,
        ...names.flatMap((name) => ["-target", name]),
        "-configuration",
        params.configuration,
        "-sdk",
        "macosx",
      ],
      params.env,
    );
    return settings.filter(
      (target) =>
        stringSetting(target.settings, "SUPPORTED_PLATFORMS")?.split(" ").includes("macosx") !==
        false,
    );
  });

const toXcodeTarget = ({ targetName, settings }: TargetSettings, projectDir: string) =>
  Effect.gen(function* () {
    const bundleId = stringSetting(settings, "PRODUCT_BUNDLE_IDENTIFIER");
    const wrapper = stringSetting(settings, "WRAPPER_EXTENSION");
    if (bundleId === undefined || wrapper === undefined || !BUNDLE_WRAPPERS.has(wrapper)) {
      return [];
    }
    const entitlementsSetting = stringSetting(settings, "CODE_SIGN_ENTITLEMENTS");
    const srcRoot = stringSetting(settings, "SRCROOT") ?? projectDir;
    const entitlements =
      entitlementsSetting === undefined
        ? undefined
        : yield* readEntitlementsFile(path.resolve(srcRoot, entitlementsSetting));
    return [{ targetName, bundleId, entitlements } satisfies XcodeTarget];
  });

export interface ReadXcodeTargetsOptions {
  readonly containerFlag: string;
  readonly containerPath: string;
  /** Directory holding the `.xcodeproj` the profiles are selected in. */
  readonly projectDir: string;
  /** The exact `.xcodeproj`; the first one in `projectDir` when omitted. */
  readonly projectPath?: string | undefined;
  readonly scheme: string;
  readonly configuration: string;
  readonly env: Record<string, string>;
}

/**
 * Every bundle target building `scheme` in `configuration` produces — the
 * scheme's own and the ones those depend on or embed — with its resolved
 * bundle id and entitlements.
 */
export const readXcodeTargets = (params: ReadXcodeTargetsOptions) =>
  Effect.gen(function* () {
    const listed = yield* showBuildSettings(
      [
        params.containerFlag,
        params.containerPath,
        "-scheme",
        params.scheme,
        "-configuration",
        params.configuration,
        "-destination",
        "generic/platform=macOS",
      ],
      params.env,
    );
    const dependent = yield* readDependentSettings(
      params,
      new Set(listed.map((target) => target.targetName)),
    );
    // xcodebuild can print one target twice.
    const settings = uniqBy([...listed, ...dependent], (target) => target.targetName);
    const targets = yield* Effect.all(
      settings.map((target) => toXcodeTarget(target, params.projectDir)),
    );
    return targets.flat();
  });

/**
 * Install profiles where Xcode finds them for the scope of the build. Xcode
 * goes by their content, not their file name, so each build adds and removes
 * copies of its own and cannot take away one another build still needs.
 */
export const installXcodeProfiles = (
  profiles: readonly { readonly path: string; readonly uuid: string }[],
) =>
  Effect.suspend(() => {
    const { userData, mobileDevice } = xcodeProfileDirectories();
    const copies = profiles.flatMap((profile) =>
      [userData, mobileDevice].map((dir) => ({
        source: profile.path,
        dir,
        target: path.join(dir, `${profile.uuid}-${randomUUID()}.provisionprofile`),
      })),
    );
    return Effect.forEach(
      copies,
      ({ source, dir, target }) =>
        Effect.acquireRelease(
          Effect.promise(async () => {
            await mkdir(dir, { recursive: true });
            await copyFile(source, target);
          }),
          () => Effect.promise(async () => rm(target, { force: true })),
        ),
      { discard: true },
    );
  });

/**
 * Select each target's profile in the project: the profile name for targets
 * that need one, none for the others (so a profile the project names for
 * another kind of distribution is not picked up).
 */
export const selectXcodeProfiles = (params: {
  readonly projectDir: string;
  readonly projectPath?: string | undefined;
  readonly configuration: string;
  readonly teamId: string;
  readonly identityName: string;
  readonly profileNamesByTarget: ReadonlyMap<string, string>;
}) =>
  Effect.gen(function* () {
    const targets = yield* discoverTargetConfigurations({
      iosDir: params.projectDir,
      projectPath: params.projectPath,
      configurationName: params.configuration,
      productTypes: MACOS_PRODUCT_TYPES,
    });
    const found = new Set(targets.map((target) => target.targetName));
    const missing = [...params.profileNamesByTarget.keys()].filter((name) => !found.has(name));
    if (missing.length > 0) {
      return yield* new XcodeProjectError({
        message: `No target named ${missing.map((name) => `"${name}"`).join(", ")} in the Xcode project under ${params.projectDir} to select a provisioning profile for.`,
      });
    }
    yield* applyTargetSigning({
      iosDir: params.projectDir,
      projectPath: params.projectPath,
      entries: targets.map((target) => ({
        targetName: target.targetName,
        buildConfigurationUuids: target.buildConfigurationUuids,
        settings: {
          teamId: params.teamId,
          signingIdentity: params.identityName,
          // eslint-disable-next-line eslint-js/no-restricted-syntax -- an empty specifier is the setting's "no profile" value, not a missing one
          profileSpecifier: params.profileNamesByTarget.get(target.targetName) ?? "",
        },
      })),
    });
  });

/** Provisioning profiles for the bundles that need one, keyed by bundle id. */
export type ResolveProfiles<ProfileError, ProfileServices> = (
  needs: readonly ProfileNeed[],
) => Effect.Effect<ReadonlyMap<string, ResolvedProfile>, ProfileError, ProfileServices>;

/**
 * Resolve, install (for the enclosing scope) and select the profiles of the
 * targets that need one. An empty map — the usual case — leaves the project
 * untouched.
 */
export const prepareXcodeProfiles = <ProfileError, ProfileServices>(params: {
  readonly resolveProfiles: ResolveProfiles<ProfileError, ProfileServices>;
  readonly identity: { readonly teamId: string; readonly name: string };
  readonly macosDir: string;
  readonly projectPath?: string | undefined;
  readonly container: { readonly flag: string; readonly containerPath: string };
  readonly scheme: string;
  readonly configuration: string;
  readonly env: Record<string, string>;
}) =>
  Effect.gen(function* () {
    const targets = yield* readXcodeTargets({
      containerFlag: params.container.flag,
      containerPath: params.container.containerPath,
      projectDir: params.macosDir,
      projectPath: params.projectPath,
      scheme: params.scheme,
      configuration: params.configuration,
      env: params.env,
    });
    const needing = targets.flatMap((target) => {
      const entitlements = entitlementsNeedingProfile(target.entitlements);
      return entitlements.length === 0 ? [] : [{ ...target, needed: entitlements }];
    });
    if (needing.length === 0) {
      return new Map<string, ResolvedProfile>();
    }
    const profiles = yield* params.resolveProfiles(
      needing.map((target) => ({ bundleId: target.bundleId, entitlements: target.needed })),
    );
    yield* installXcodeProfiles([...profiles.values()]);
    yield* selectXcodeProfiles({
      projectDir: params.macosDir,
      projectPath: params.projectPath,
      configuration: params.configuration,
      teamId: params.identity.teamId,
      identityName: params.identity.name,
      profileNamesByTarget: new Map(
        needing.flatMap((target) => {
          const profile = profiles.get(target.bundleId);
          return profile === undefined ? [] : [[target.targetName, profile.name] as const];
        }),
      ),
    });
    return profiles;
  });
