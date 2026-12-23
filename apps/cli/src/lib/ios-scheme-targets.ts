/**
 * The targets one iOS build signs. A project can hold several apps
 * (production and staging, a companion watch app); the scheme says which one
 * is archived, and only that app and what it depends on or embeds needs
 * credentials.
 */
import path from "node:path";

import { asRecord } from "@better-update/type-guards";
// Default import for the reason given in update-channel-native.ts.
import configPlugins from "@expo/config-plugins";
import { Effect, FileSystem } from "effect";

import type { XcodeProject } from "xcode";

import { dependentTargets, IOS_FILTERS } from "./xcode-target-graph";
import {
  isIosApp,
  listTargetConfigurations,
  locateXcodeProject,
  parseProject,
  pickMainTarget,
  requireSignable,
  SIGNED_PRODUCT_TYPES,
} from "./xcode-targets";

import type { XcodeProjectError } from "./exit-codes";
import type { DiscoveredTarget, TargetConfigurations } from "./xcode-targets";

const { XML } = configPlugins;

export interface SchemeTargetsOptions {
  readonly iosDir: string;
  /** The exact `.xcodeproj`; the first one in `iosDir` when omitted. */
  readonly projectPath?: string | undefined;
  readonly configurationName: string;
  /** The scheme that gets archived and the container it is looked up in. */
  readonly scheme:
    | { readonly name: string; readonly containerPath: string }
    /** No container to build from: every target of the project counts. */
    | undefined;
  /** The app's expected bundle id; decides between several apps. */
  readonly bundleId?: string | undefined;
  /** The environment of the build, which its settings can refer to. */
  readonly env?: Record<string, string>;
}

const records = (value: unknown): readonly Record<string, unknown>[] =>
  (Array.isArray(value) ? value : []).flatMap((item: unknown) => {
    const record = asRecord(item);
    return record === undefined ? [] : [record];
  });

/** Names of the targets a parsed `.xcscheme` lists for archiving. */
const archivedTargetNames = (scheme: unknown): readonly string[] =>
  records(asRecord(asRecord(scheme)?.["Scheme"])?.["BuildAction"])
    .flatMap((action) => records(action["BuildActionEntries"]))
    .flatMap((entries) => records(entries["BuildActionEntry"]))
    .filter((entry) => asRecord(entry["$"])?.["buildForArchiving"] !== "NO")
    .flatMap((entry) => records(entry["BuildableReference"]))
    .flatMap((reference) => {
      const name = asRecord(reference["$"])?.["BlueprintName"];
      return typeof name === "string" ? [name] : [];
    });

/** What the shared scheme file names; empty when there is none that can be read. */
const readSchemeTargetNames = (
  containers: readonly string[],
  scheme: string,
): Effect.Effect<readonly string[], never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const container of new Set(containers)) {
      const names = yield* fs
        .readFileString(path.join(container, "xcshareddata", "xcschemes", `${scheme}.xcscheme`))
        .pipe(
          Effect.flatMap((text) => Effect.tryPromise(async () => XML.parseXMLAsync(text))),
          Effect.map(archivedTargetNames),
          Effect.orElseSucceed((): readonly string[] => []),
        );
      if (names.length > 0) {
        return names;
      }
    }
    return [];
  });

/**
 * The targets reached from `roots`, or undefined when no iOS app is among them:
 * the scheme then belongs to another project, or was not understood.
 */
const reachableTargets = (
  project: XcodeProject,
  targets: readonly TargetConfigurations[],
  roots: ReadonlySet<string>,
): readonly TargetConfigurations[] | undefined => {
  const names = new Set([
    ...roots,
    ...dependentTargets(project, roots, SIGNED_PRODUCT_TYPES, IOS_FILTERS),
  ]);
  const reached = targets.filter((target) => names.has(target.targetName));
  return reached.some(isIosApp) ? reached : undefined;
};

/** The app that a build of `targets` produces, given the targets the scheme starts from. */
const pickApp = <Target extends TargetConfigurations>(
  targets: readonly Target[],
  roots: ReadonlySet<string>,
  bundleId: string | undefined,
): Target | undefined => {
  // An app the scheme lists itself comes before one that app depends on.
  const listed = targets.filter((target) => roots.has(target.targetName) && isIosApp(target));
  const candidates = listed.length === 0 ? targets : listed;
  return (
    candidates.find((target) => isIosApp(target) && target.bundleId === bundleId) ??
    pickMainTarget(candidates)
  );
};

/**
 * The targets the build of a scheme signs and the app it produces. Without a
 * shared scheme file Xcode generates one per target, named after it. A scheme
 * that still leads nowhere leaves every target of the project in, and the
 * expected bundle id picks the app.
 */
export const readSchemeTargets = (options: SchemeTargetsOptions) =>
  Effect.gen(function* () {
    const projectPath = yield* locateXcodeProject(options);
    const pbxprojPath = path.join(projectPath, "project.pbxproj");
    const project = yield* parseProject(pbxprojPath);
    const all = listTargetConfigurations(project, options.configurationName);

    const { scheme } = options;
    const listed =
      scheme === undefined
        ? []
        : yield* readSchemeTargetNames([scheme.containerPath, projectPath], scheme.name);
    const roots = new Set(listed.length === 0 && scheme !== undefined ? [scheme.name] : listed);
    const inScheme = reachableTargets(project, all, roots);

    const targets = inScheme ?? all;
    const mainTarget = pickApp(targets, roots, options.bundleId);
    return { project, pbxprojPath, targets, roots, mainTarget };
  });

export interface SchemeTargets {
  /** The app and every extension, App Clip and watch app that ships in it. */
  readonly signedTargets: readonly DiscoveredTarget[];
  readonly mainTarget: DiscoveredTarget | undefined;
}

/** {@link readSchemeTargets}, failing on a target that cannot be signed. */
export const discoverSchemeTargets = (
  options: SchemeTargetsOptions,
): Effect.Effect<SchemeTargets, XcodeProjectError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const { targets, roots, pbxprojPath } = yield* readSchemeTargets(options);
    const signedTargets = yield* requireSignable(targets, { ...options, pbxprojPath });
    return { signedTargets, mainTarget: pickApp(signedTargets, roots, options.bundleId) };
  });
