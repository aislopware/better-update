/**
 * What a scheme really builds: `xcodebuild -scheme -showBuildSettings` prints
 * only the targets of the scheme's build action, and Xcode builds everything
 * those depend on or embed with them. A default app scheme names the app alone,
 * so its extensions are found here, in the project file.
 */
import { asRecord } from "@better-update/type-guards";

import type { XcodeProject } from "xcode";

import { unquote } from "./xcode-targets";

type PbxObject = Record<string, unknown>;

const TARGET_SECTIONS = ["PBXNativeTarget", "PBXAggregateTarget"];

const sectionEntries = (project: XcodeProject, section: string): readonly [string, PbxObject][] =>
  Object.entries(project.hash.project.objects[section] ?? {}).flatMap(([uuid, value]) =>
    typeof value === "string" ? [] : [[uuid, value] satisfies [string, PbxObject]],
  );

/** The UUIDs of a pbxproj list, whose items are parsed as `{ value, comment }`. */
const references = (list: unknown): readonly string[] =>
  Array.isArray(list)
    ? list.flatMap((item: unknown) => {
        const value = asRecord(item)?.["value"] ?? item;
        return typeof value === "string" ? [value] : [];
      })
    : [];

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? unquote(value) : undefined;

/** The platform filters of a dependency that a macOS build still follows. */
export const MACOS_FILTERS: ReadonlySet<string> = new Set(["macos", "maccatalyst"]);

/** The same for an iOS build; a watch app inside it filters its own dependencies by watchOS. */
export const IOS_FILTERS: ReadonlySet<string> = new Set(["ios", "watchos"]);

/** False for a dependency a multiplatform target limits to other platforms ("iOS" in Xcode's list). */
const appliesTo = (entry: PbxObject, platforms: ReadonlySet<string>): boolean => {
  const filters = [text(entry["platformFilter"]), ...references(entry["platformFilters"])].filter(
    (filter): filter is string => filter !== undefined,
  );
  return filters.length === 0 || filters.some((filter) => platforms.has(unquote(filter)));
};

/**
 * Names of the targets of `productTypes` that `schemeTargets` reach through
 * target dependencies and copy-files (embed) phases, without the scheme's own.
 * Dependencies filtered to platforms outside `platforms` are not followed.
 */
export const dependentTargets = (
  project: XcodeProject,
  schemeTargets: ReadonlySet<string>,
  productTypes: ReadonlySet<string>,
  platforms: ReadonlySet<string>,
): readonly string[] => {
  const targets = new Map(TARGET_SECTIONS.flatMap((name) => sectionEntries(project, name)));
  const dependencies = new Map(sectionEntries(project, "PBXTargetDependency"));
  const buildFiles = new Map(sectionEntries(project, "PBXBuildFile"));
  const copyPhases = new Map(sectionEntries(project, "PBXCopyFilesBuildPhase"));
  const targetByProduct = new Map(
    [...targets].flatMap(([uuid, target]) => {
      const product = text(target["productReference"]);
      return product === undefined ? [] : [[product, uuid] as const];
    }),
  );

  const directlyNeeded = (target: PbxObject): readonly string[] => [
    ...references(target["dependencies"]).flatMap((uuid) => {
      const dependency = dependencies.get(uuid);
      const needed = text(dependency?.["target"]);
      return dependency === undefined || needed === undefined || !appliesTo(dependency, platforms)
        ? []
        : [needed];
    }),
    ...references(target["buildPhases"])
      .flatMap((uuid) => references(copyPhases.get(uuid)?.["files"]))
      .flatMap((uuid) => {
        const file = buildFiles.get(uuid);
        const product = text(file?.["fileRef"]);
        const embedded = product === undefined ? undefined : targetByProduct.get(product);
        return file === undefined || embedded === undefined || !appliesTo(file, platforms)
          ? []
          : [embedded];
      }),
  ];

  const nameOf = (uuid: string) => text(targets.get(uuid)?.["name"]);
  const reached = new Set(
    [...targets.keys()].filter((uuid) => {
      const name = nameOf(uuid);
      return name !== undefined && schemeTargets.has(name);
    }),
  );
  // A Set yields what is added while it is iterated, so this walks the whole graph.
  for (const uuid of reached) {
    for (const needed of directlyNeeded(targets.get(uuid) ?? {})) {
      reached.add(needed);
    }
  }
  return [...reached].flatMap((uuid) => {
    const name = nameOf(uuid);
    const productType = text(targets.get(uuid)?.["productType"]);
    return name !== undefined &&
      productType !== undefined &&
      productTypes.has(productType) &&
      !schemeTargets.has(name)
      ? [name]
      : [];
  });
};
