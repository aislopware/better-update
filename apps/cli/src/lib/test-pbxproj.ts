import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export interface TestTarget {
  readonly name: string;
  /** Product type without the `com.apple.product-type.` prefix. */
  readonly type: string;
  /** Build settings of the target's Release configuration. */
  readonly settings: Readonly<Record<string, string>>;
  /** Names of the targets it depends on. */
  readonly dependsOn?: readonly string[];
  /** Names of the targets whose products it embeds. */
  readonly embeds?: readonly string[];
}

/** A list item; the parser wants the comment Xcode writes after it. */
const reference = (id: string) => `${id} /* ${id} */,`;

const section = (name: string, objects: readonly string[]) =>
  [`/* Begin ${name} section */`, ...objects, `/* End ${name} section */`].join("\n");

/** A `project.pbxproj` with one Release configuration, its targets in the given order. */
export const renderPbxproj = (targets: readonly TestTarget[]): string => {
  const dependencies = targets.flatMap(({ name, dependsOn = [] }) =>
    dependsOn.map((to) => ({ id: `DEP_${name}_${to}`, to })),
  );
  const embeds = targets.flatMap(({ name, embeds: products = [] }) =>
    products.map((product) => ({ id: `FILE_${name}_${product}`, product })),
  );
  return `// !$*UTF8*$!
{
archiveVersion = 1;
classes = {};
objectVersion = 56;
objects = {
${section(
  "PBXBuildFile",
  embeds.map(({ id, product }) => `${id} = {isa = PBXBuildFile; fileRef = PRODUCT_${product}; };`),
)}
${section(
  "PBXCopyFilesBuildPhase",
  targets.map(
    ({ name, embeds: products = [] }) =>
      `EMBED_${name} = {isa = PBXCopyFilesBuildPhase; files = (${products.map((product) => reference(`FILE_${name}_${product}`)).join(" ")}); };`,
  ),
)}
${section(
  "PBXNativeTarget",
  targets.map(
    ({ name, type, dependsOn = [] }) =>
      `TARGET_${name} /* ${name} */ = {isa = PBXNativeTarget; buildConfigurationList = LIST_${name}; buildPhases = (${reference(`EMBED_${name}`)} ); buildRules = (); dependencies = (${dependsOn.map((to) => reference(`DEP_${name}_${to}`)).join(" ")}); name = "${name}"; productReference = PRODUCT_${name}; productType = "com.apple.product-type.${type}"; };`,
  ),
)}
${section(
  "PBXTargetDependency",
  dependencies.map(({ id, to }) => `${id} = {isa = PBXTargetDependency; target = TARGET_${to}; };`),
)}
${section(
  "XCBuildConfiguration",
  targets.map(
    ({ name, settings }) =>
      `RELEASE_${name} = {isa = XCBuildConfiguration; buildSettings = {${Object.entries(settings)
        .map(([key, value]) => `${/\W/u.test(key) ? `"${key}"` : key} = "${value}";`)
        .join(" ")} }; name = Release; };`,
  ),
)}
${section(
  "XCConfigurationList",
  targets.map(
    ({ name }) =>
      `LIST_${name} = {isa = XCConfigurationList; buildConfigurations = (${reference(`RELEASE_${name}`)} ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };`,
  ),
)}
};
rootObject = PROJECT;
}
`;
};

/** Write `<dir>/<name>.xcodeproj` and return its path. */
export const writeXcodeProject = async (
  dir: string,
  name: string,
  targets: readonly TestTarget[],
): Promise<string> => {
  const projectPath = path.join(dir, `${name}.xcodeproj`);
  await mkdir(projectPath, { recursive: true });
  await writeFile(path.join(projectPath, "project.pbxproj"), renderPbxproj(targets));
  return projectPath;
};

const schemeEntry = (target: string, archived: boolean) =>
  `<BuildActionEntry buildForTesting="YES" buildForArchiving="${archived ? "YES" : "NO"}">
      <BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="TARGET_${target}" BuildableName="${target}.app" BlueprintName="${target}" ReferencedContainer="container:App.xcodeproj"></BuildableReference>
    </BuildActionEntry>`;

/** Share a scheme in `container` that builds `targets`; those in `notArchived` for other actions only. */
export const writeScheme = async (
  container: string,
  scheme: string,
  targets: readonly string[],
  notArchived: readonly string[] = [],
): Promise<void> => {
  const dir = path.join(container, "xcshareddata", "xcschemes");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, `${scheme}.xcscheme`),
    `<?xml version="1.0" encoding="UTF-8"?>
<Scheme version="1.7"><BuildAction buildImplicitDependencies="YES"><BuildActionEntries>
${[...targets.map((target) => schemeEntry(target, true)), ...notArchived.map((target) => schemeEntry(target, false))].join("\n")}
</BuildActionEntries></BuildAction></Scheme>
`,
  );
};
