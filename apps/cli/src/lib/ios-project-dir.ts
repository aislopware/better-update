/**
 * Where a build profile's Xcode project lives. An explicit `workspace` /
 * `project` names the container that ships, wherever it is (`iosApp/`, a
 * monorepo package). A workspace need not be next to its project, so the
 * directory of the `.xcodeproj` and the one pods are installed in are looked
 * up apart.
 */
import path from "node:path";

import { FileSystem, Effect } from "effect";

/** Container paths of a build profile, relative to the project root. */
export interface XcodeContainerPaths {
  readonly workspace?: string | undefined;
  readonly project?: string | undefined;
}

/** The directory of the container the profile names, or undefined when it names none. */
export const explicitXcodeDir = (
  projectRoot: string,
  container: XcodeContainerPaths,
): string | undefined => {
  const explicit = container.workspace ?? container.project;
  if (explicit === undefined) {
    return undefined;
  }
  const dir = path.dirname(path.resolve(projectRoot, explicit));
  // `App.xcodeproj/project.xcworkspace`, the workspace every project embeds.
  return dir.endsWith(".xcodeproj") ? path.dirname(dir) : dir;
};

/**
 * The exact `.xcodeproj` the profile names, or undefined when it has to be
 * looked up in the project directory. A `project` set next to a `workspace`
 * says which of the workspace's projects gets signed.
 */
export const explicitXcodeProject = (
  projectRoot: string,
  container: XcodeContainerPaths,
): string | undefined => {
  if (container.project !== undefined) {
    return path.resolve(projectRoot, container.project);
  }
  if (container.workspace === undefined) {
    return undefined;
  }
  const parent = path.dirname(path.resolve(projectRoot, container.workspace));
  return parent.endsWith(".xcodeproj") ? parent : undefined;
};

const holdsXcodeProject = (dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
    return entries.some((entry) => entry.endsWith(".xcodeproj"));
  });

export interface IosProject {
  /** The directory of the `.xcodeproj`: targets, signing and the Expo.plist. */
  readonly iosDir: string;
  /** The exact `.xcodeproj`; the first one in `iosDir` when undefined. */
  readonly projectPath: string | undefined;
}

/**
 * The iOS project of a profile. A workspace that has no project beside it (one
 * at the root over `ios/App.xcodeproj`) leaves the conventional `ios/`, and
 * where that holds none either, its own directory.
 */
export const locateIosProject = (
  projectRoot: string,
  container: XcodeContainerPaths = {},
): Effect.Effect<IosProject, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const conventional = path.join(projectRoot, "ios");
    const projectPath = explicitXcodeProject(projectRoot, container);
    if (projectPath !== undefined) {
      return { iosDir: path.dirname(projectPath), projectPath };
    }
    const workspaceDir = explicitXcodeDir(projectRoot, container);
    if (workspaceDir === undefined) {
      return { iosDir: conventional, projectPath };
    }
    const inConventional =
      !(yield* holdsXcodeProject(workspaceDir)) && (yield* holdsXcodeProject(conventional));
    return { iosDir: inConventional ? conventional : workspaceDir, projectPath };
  });

/**
 * Where `pod install` runs: next to the workspace it writes, else next to the
 * project; undefined when neither has a Podfile.
 */
export const locatePodfileDir = (
  projectRoot: string,
  container: XcodeContainerPaths,
  projectDir: string,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const dir of new Set([
      explicitXcodeDir(projectRoot, container) ?? projectDir,
      projectDir,
    ])) {
      const hasPodfile = yield* fs
        .exists(path.join(dir, "Podfile"))
        .pipe(Effect.orElseSucceed(() => false));
      if (hasPodfile) {
        return dir;
      }
    }
    return undefined;
  });
