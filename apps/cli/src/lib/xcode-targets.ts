import { readFileSync } from "node:fs";
import path from "node:path";

import { FileSystem, Effect } from "effect";

import type { PBXNativeTarget, PbxprojHash, XcodeProject } from "xcode";

import { XcodeProjectError } from "./exit-codes";
import { showBuildSettings } from "./xcode-show-settings";

type BuildSettings = Readonly<Record<string, unknown>>;

const APPLICATION_PRODUCT_TYPE = "com.apple.product-type.application";

export const APP_CLIP_PRODUCT_TYPE = "com.apple.product-type.application.on-demand-install-capable";

/** iOS apps that only carry something else: an iMessage extension, a watch-only app. */
const CONTAINER_APP_PRODUCT_TYPES: ReadonlySet<string> = new Set([
  "com.apple.product-type.application.messages",
  "com.apple.product-type.application.watchapp2-container",
]);

const WATCH_PRODUCT_TYPES: ReadonlySet<string> = new Set([
  "com.apple.product-type.application.watchapp2",
  "com.apple.product-type.watchkit2-extension",
]);

/**
 * Product types whose targets require code-signing with a provisioning profile,
 * spelled as in Xcode's own `.xcspec` files.
 */
export const SIGNED_PRODUCT_TYPES: ReadonlySet<string> = new Set([
  APPLICATION_PRODUCT_TYPE,
  APP_CLIP_PRODUCT_TYPE,
  ...CONTAINER_APP_PRODUCT_TYPES,
  ...WATCH_PRODUCT_TYPES,
  "com.apple.product-type.app-extension",
  "com.apple.product-type.app-extension.intents-service",
  "com.apple.product-type.app-extension.messages",
  "com.apple.product-type.app-extension.messages-sticker-pack",
  "com.apple.product-type.extensionkit-extension",
  "com.apple.product-type.tv-app-extension",
]);

/** A signed target, and its bundle id when the project file itself spells one out. */
export interface TargetConfigurations {
  readonly targetName: string;
  /**
   * As written, so it can hold a variable (`$(APP_ID)`). Absent when it comes from an
   * xcconfig file or the project's own settings.
   */
  readonly bundleId: string | undefined;
  readonly productType: string;
  /** Built for watchOS only. A modern watch app has the product type of an iOS app. */
  readonly isWatch: boolean;
  /** UUIDs of all build configurations that contain this target's settings (one per scheme config). */
  readonly buildConfigurationUuids: readonly string[];
}

export interface DiscoveredTarget extends TargetConfigurations {
  /** With its variables resolved. */
  readonly bundleId: string;
}

export interface DiscoverSignedTargetsOptions {
  readonly iosDir: string;
  /** The exact `.xcodeproj`; the first one in `iosDir` when omitted. */
  readonly projectPath?: string | undefined;
  readonly configurationName: string;
  /** Which product types count as signed; {@link SIGNED_PRODUCT_TYPES} when omitted. */
  readonly productTypes?: ReadonlySet<string>;
  /** The environment of the build, which its settings can refer to. */
  readonly env?: Record<string, string>;
}

interface XcodeModule {
  readonly project: (projectPath: string) => XcodeProject;
}

const loadXcodeModule = (): XcodeModule =>
  // eslint-disable-next-line typescript/no-unsafe-type-assertion -- CJS require returns `any`; narrow at the xcode package boundary
  require("xcode") as XcodeModule;

interface PbxprojParser {
  readonly parse: (text: string) => PbxprojHash;
}

const loadPbxprojParser = (): PbxprojParser =>
  // eslint-disable-next-line typescript/no-unsafe-type-assertion -- CJS require returns `any`; narrow at the xcode package boundary
  require("xcode/lib/parser/pbxproj") as PbxprojParser;

// A string or a comment, whichever starts first, so that digits in a build script
// are no value; else a value of digits only or a key that ends in `_comment`.
const STRING_COMMENT_OR_LOSSY =
  /"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|(?<=[=(,]\s*)\d+(?=\s*[;,)])|(?<![\w.])[\w.]*_comment(?=\s*=)/gu;

/**
 * Quote what a project would lose when it is written back. The parser reads a value
 * of digits only as a JS number: `0800123456` would lose its zero and an id over
 * 2^53 its last digits. The writer takes a key such as `PR_comment` for the
 * parser's own record of a comment and leaves it out.
 */
const quoteLossyTokens = (pbxproj: string): string =>
  pbxproj.replaceAll(STRING_COMMENT_OR_LOSSY, (token) =>
    /^["/]/u.test(token) || String(Number(token)) === token ? token : `"${token}"`,
  );

/**
 * Strip surrounding quotes from a pbxproj string value. `xcode` returns values
 * verbatim from the project file, so identifiers like productType are usually
 * wrapped in double quotes (e.g. `"com.apple.product-type.application"`).
 */
export const unquote = (value: string): string =>
  value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;

export const findXcodeProjectDir = (
  iosDir: string,
): Effect.Effect<string, XcodeProjectError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const entries = yield* fs.readDirectory(iosDir).pipe(
      Effect.mapError(
        (cause) =>
          new XcodeProjectError({
            message: `Failed to read ${iosDir}: ${String(cause)}`,
          }),
      ),
    );
    const projectDir = entries.find((entry) => entry.endsWith(".xcodeproj"));
    if (!projectDir) {
      return yield* new XcodeProjectError({
        message: `No .xcodeproj directory found under ${iosDir}. Did "expo prebuild" run?`,
      });
    }
    return path.join(iosDir, projectDir);
  });

/** The `.xcodeproj` to read: the one named, else the one found in `iosDir`. */
export const locateXcodeProject = (location: {
  readonly iosDir: string;
  readonly projectPath?: string | undefined;
}): Effect.Effect<string, XcodeProjectError, FileSystem.FileSystem> =>
  location.projectPath === undefined
    ? findXcodeProjectDir(location.iosDir)
    : Effect.succeed(location.projectPath);

export const parseProject = (pbxprojPath: string): Effect.Effect<XcodeProject, XcodeProjectError> =>
  Effect.try({
    try: () => {
      const project = loadXcodeModule().project(pbxprojPath);
      project.hash = loadPbxprojParser().parse(quoteLossyTokens(readFileSync(pbxprojPath, "utf8")));
      return project;
    },
    catch: (cause) =>
      new XcodeProjectError({
        message: `Failed to parse ${pbxprojPath}: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

const collectConfigUuidsForTarget = (
  project: XcodeProject,
  target: PBXNativeTarget,
  configurationName: string,
): readonly string[] => {
  const configListSection = project.pbxXCConfigurationList();
  const configList = configListSection[target.buildConfigurationList];
  if (!configList || typeof configList === "string") {
    return [];
  }
  const buildConfigSection = project.pbxXCBuildConfigurationSection();
  return configList.buildConfigurations
    .map((entry) => entry.value)
    .filter((uuid) => {
      const cfg = buildConfigSection[uuid];
      if (!cfg || typeof cfg === "string") {
        return false;
      }
      return unquote(cfg.name) === configurationName;
    });
};

const stringSetting = (settings: BuildSettings, key: string): string | undefined => {
  const raw = settings[key];
  return typeof raw === "string" ? unquote(raw) : undefined;
};

/**
 * Whether a target only builds for watchOS. Settings it inherits from the
 * project are not in its own configuration, so an unset SDK means iOS.
 */
const isWatchTarget = (productType: string, settings: BuildSettings): boolean => {
  if (WATCH_PRODUCT_TYPES.has(productType)) {
    return true;
  }
  const sdkRoot = stringSetting(settings, "SDKROOT");
  if (sdkRoot === "watchos") {
    return true;
  }
  const platforms = stringSetting(settings, "SUPPORTED_PLATFORMS")?.split(" ");
  if (platforms?.includes("watchos") === true) {
    return !platforms.includes("iphoneos");
  }
  return (
    sdkRoot === undefined &&
    settings["WATCHOS_DEPLOYMENT_TARGET"] !== undefined &&
    settings["IPHONEOS_DEPLOYMENT_TARGET"] === undefined
  );
};

/**
 * The project's targets of `productTypes`. One without a `configurationName`
 * configuration is listed with no configuration UUIDs: whether that is an error
 * depends on whether the build needs the target.
 */
export const listTargetConfigurations = (
  project: XcodeProject,
  configurationName: string,
  productTypes: ReadonlySet<string> = SIGNED_PRODUCT_TYPES,
): readonly TargetConfigurations[] =>
  Object.values(project.pbxNativeTargetSection()).flatMap((entry) => {
    // The section also maps `<uuid>_comment` keys to plain strings.
    if (typeof entry === "string") {
      return [];
    }
    const productType = unquote(entry.productType);
    if (!productTypes.has(productType)) {
      return [];
    }
    const buildConfigurationUuids = collectConfigUuidsForTarget(project, entry, configurationName);
    const [configUuid] = buildConfigurationUuids;
    const configuration =
      configUuid === undefined ? undefined : project.pbxXCBuildConfigurationSection()[configUuid];
    const settings: BuildSettings =
      configuration === undefined || typeof configuration === "string"
        ? {}
        : configuration.buildSettings;
    return [
      {
        targetName: unquote(entry.name),
        bundleId: stringSetting(settings, "PRODUCT_BUNDLE_IDENTIFIER") || undefined,
        productType,
        isWatch: isWatchTarget(productType, settings),
        buildConfigurationUuids,
      },
    ];
  });

/** Fail on the first target that does not have the build configuration. */
const requireConfigurations = (
  targets: readonly TargetConfigurations[],
  configurationName: string,
  pbxprojPath: string,
): Effect.Effect<readonly TargetConfigurations[], XcodeProjectError> => {
  const missing = targets.find((target) => target.buildConfigurationUuids.length === 0);
  if (missing !== undefined) {
    return Effect.fail(
      new XcodeProjectError({
        message: `Target "${missing.targetName}" has no "${configurationName}" build configuration in ${pbxprojPath}.`,
      }),
    );
  }
  return targets.length === 0
    ? Effect.fail(
        new XcodeProjectError({
          message: `No signed native targets found in ${pbxprojPath} for configuration "${configurationName}".`,
        }),
      )
    : Effect.succeed(targets);
};

/** A reference to another build setting: `$(APP_ID)`, `${PRODUCT_NAME:rfc1034identifier}`. */
export const hasBuildVariable = (value: string): boolean => /\$[({]/u.test(value);

/**
 * Bundle ids with the variables in them resolved. Only `xcodebuild` can do that: a
 * variable may come from an xcconfig file, the project's settings or Xcode itself.
 */
const resolveBundleIds = (
  targets: readonly TargetConfigurations[],
  { configurationName, pbxprojPath, env = {} }: SignableOptions,
): Effect.Effect<readonly TargetConfigurations[], XcodeProjectError> =>
  Effect.gen(function* () {
    const unresolved = targets.filter(
      ({ bundleId }) => bundleId !== undefined && hasBuildVariable(bundleId),
    );
    const [first] = unresolved;
    if (first === undefined) {
      return targets;
    }
    const failure = ({ targetName, bundleId }: TargetConfigurations, detail: string) =>
      new XcodeProjectError({
        message: `PRODUCT_BUNDLE_IDENTIFIER of target "${targetName}" is ${bundleId}, and its variable could not be resolved for the "${configurationName}" configuration: ${detail} Write the bundle id out in the target's build settings.`,
      });
    const settings = yield* showBuildSettings(
      [
        "-project",
        path.dirname(pbxprojPath),
        ...unresolved.flatMap(({ targetName }) => ["-target", targetName]),
        "-configuration",
        configurationName,
      ],
      env,
    ).pipe(Effect.mapError((error) => failure(first, error.message)));
    const resolved = new Map(
      settings.map((target) => [
        target.targetName,
        stringSetting(target.settings, "PRODUCT_BUNDLE_IDENTIFIER"),
      ]),
    );
    // eslint-disable-next-line unicorn/no-array-method-this-argument -- false positive: Effect.forEach(iterable, f) is not Array.prototype.forEach
    return yield* Effect.forEach(targets, (target) => {
      if (!unresolved.includes(target)) {
        return Effect.succeed(target);
      }
      const bundleId = resolved.get(target.targetName);
      return bundleId === undefined || bundleId === "" || hasBuildVariable(bundleId)
        ? Effect.fail(failure(target, "xcodebuild reports no value for it."))
        : Effect.succeed({ ...target, bundleId });
    });
  });

export interface SignableOptions {
  readonly configurationName: string;
  readonly pbxprojPath: string;
  readonly env?: Record<string, string> | undefined;
}

/** Fail unless every target can be signed: it has the configuration and a bundle id. */
export const requireSignable = (
  targets: readonly TargetConfigurations[],
  options: SignableOptions,
): Effect.Effect<readonly DiscoveredTarget[], XcodeProjectError> =>
  requireConfigurations(targets, options.configurationName, options.pbxprojPath).pipe(
    Effect.flatMap((configured) => resolveBundleIds(configured, options)),
    Effect.flatMap((configured) =>
      // eslint-disable-next-line unicorn/no-array-method-this-argument -- false positive: Effect.forEach(iterable, f) is not Array.prototype.forEach
      Effect.forEach(configured, ({ bundleId, ...target }) =>
        bundleId === undefined
          ? Effect.fail(
              new XcodeProjectError({
                message: `Target "${target.targetName}" is missing PRODUCT_BUNDLE_IDENTIFIER in the "${options.configurationName}" configuration.`,
              }),
            )
          : Effect.succeed({ ...target, bundleId }),
      ),
    ),
  );

const readTargets = (options: DiscoverSignedTargetsOptions) =>
  Effect.gen(function* () {
    const pbxprojPath = path.join(yield* locateXcodeProject(options), "project.pbxproj");
    const project = yield* parseProject(pbxprojPath);
    const targets = listTargetConfigurations(
      project,
      options.configurationName,
      options.productTypes,
    );
    return { targets, pbxprojPath };
  });

/**
 * {@link discoverSignedTargets} without the bundle ids being required, for a
 * caller that only writes settings into the targets' configurations.
 */
export const discoverTargetConfigurations = (
  options: DiscoverSignedTargetsOptions,
): Effect.Effect<readonly TargetConfigurations[], XcodeProjectError, FileSystem.FileSystem> =>
  readTargets(options).pipe(
    Effect.flatMap(({ targets, pbxprojPath }) =>
      requireConfigurations(targets, options.configurationName, pbxprojPath),
    ),
  );

/**
 * Enumerate every code-signed native target (apps + extensions) declared in the
 * `.xcodeproj`, whichever scheme builds it, restricted to a given build configuration
 * (e.g. "Release"). Pod targets and other library product types are excluded.
 *
 * The returned `buildConfigurationUuids` list is the set of XCBuildConfiguration
 * UUIDs that belong to this target *and* match `configurationName` — the
 * per-target signing mutator writes settings into exactly those configurations.
 */
export const discoverSignedTargets = (
  options: DiscoverSignedTargetsOptions,
): Effect.Effect<readonly DiscoveredTarget[], XcodeProjectError, FileSystem.FileSystem> =>
  readTargets(options).pipe(
    Effect.flatMap(({ targets, pbxprojPath }) =>
      requireSignable(targets, { ...options, pbxprojPath }),
    ),
  );

/**
 * Like {@link discoverSignedTargets}, but tolerant of a project that hasn't been
 * prebuilt: returns `undefined` when `projectPath`, or without one any
 * `.xcodeproj` in `iosDir`, is absent (a managed Expo app before `expo prebuild`). A genuine parse
 * error in an existing project still surfaces. Used by `credentials configure`,
 * which runs outside a build and must degrade to the main bundle id from the
 * Expo config when the native project isn't generated yet.
 */
export const discoverSignedTargetsIfPresent = (
  options: DiscoverSignedTargetsOptions,
): Effect.Effect<
  readonly DiscoveredTarget[] | undefined,
  XcodeProjectError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* (
      options.projectPath === undefined
        ? fs
            .readDirectory(options.iosDir)
            .pipe(Effect.map((entries) => entries.some((entry) => entry.endsWith(".xcodeproj"))))
        : fs.exists(options.projectPath)
    ).pipe(Effect.orElseSucceed(() => false));
    return exists ? yield* discoverSignedTargets(options) : undefined;
  });

/** An iOS app that can be the product of a build: not a watch app, extension or App Clip. */
export const isIosApp = (target: TargetConfigurations): boolean =>
  !target.isWatch &&
  (target.productType === APPLICATION_PRODUCT_TYPE ||
    CONTAINER_APP_PRODUCT_TYPES.has(target.productType));

/**
 * Pick the "main" target from a discovered set: the iOS app, else anything but
 * a watch target, else the first one. Shared by the build pipeline and
 * `credentials configure` so both agree on which bundle id is primary.
 */
export const pickMainTarget = <Target extends TargetConfigurations>(
  targets: readonly Target[],
): Target | undefined =>
  targets.find((target) => isIosApp(target) && target.productType === APPLICATION_PRODUCT_TYPE) ??
  targets.find(isIosApp) ??
  targets.find((target) => !target.isWatch) ??
  targets[0];
