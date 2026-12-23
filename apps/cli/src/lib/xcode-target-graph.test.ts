import type { XcodeProject } from "xcode";

import { dependentTargets, IOS_FILTERS, MACOS_FILTERS } from "./xcode-target-graph";

const target = (
  name: string,
  productType: string,
  links: { readonly dependencies?: readonly string[]; readonly phases?: readonly string[] } = {},
) => ({
  isa: "PBXNativeTarget",
  name: `"${name}"`,
  productType: `"com.apple.product-type.${productType}"`,
  productReference: `product-${name}`,
  dependencies: (links.dependencies ?? []).map((value) => ({ value, comment: "" })),
  buildPhases: (links.phases ?? []).map((value) => ({ value, comment: "" })),
});

/**
 * App → Aggregate → SystemExtension, App embeds Widget (no dependency), Widget
 * → Service; Phone is for iOS only, and nothing reaches Other.
 */
const project = {
  hash: {
    project: {
      objects: {
        PBXNativeTarget: {
          app: target("App", "application", {
            dependencies: ["dep-aggregate", "dep-phone"],
            phases: ["embed", "sources"],
          }),
          app_comment: "App",
          extension: target("System Extension", "system-extension"),
          widget: target("Widget", "app-extension", { dependencies: ["dep-service"] }),
          service: target("Service", "xpc-service", { dependencies: ["dep-app"] }),
          phone: target("Phone", "app-extension"),
          tool: target("tool", "tool"),
          other: target("Other", "application"),
        },
        PBXAggregateTarget: {
          aggregate: {
            isa: "PBXAggregateTarget",
            name: "Everything",
            dependencies: [{ value: "dep-extension", comment: "" }],
            buildPhases: [],
          },
        },
        PBXTargetDependency: {
          "dep-aggregate": { target: "aggregate" },
          "dep-extension": { target: "extension", platformFilters: ["ios", "macos"] },
          "dep-service": { target: "service" },
          "dep-app": { target: "app" },
          "dep-phone": { target: "phone", platformFilter: "ios" },
        },
        PBXCopyFilesBuildPhase: {
          embed: {
            files: [
              { value: "file-widget", comment: "" },
              { value: "file-tool", comment: "" },
              { value: "file-image", comment: "" },
            ],
          },
        },
        PBXBuildFile: {
          "file-widget": { fileRef: "product-Widget" },
          "file-tool": { fileRef: "product-tool" },
          "file-image": { fileRef: "image" },
        },
      },
    },
  },
} as unknown as XcodeProject;

const BUNDLES = new Set(
  ["application", "app-extension", "system-extension", "xpc-service"].map(
    (type) => `com.apple.product-type.${type}`,
  ),
);

describe(dependentTargets, () => {
  it("follows dependencies and embed phases from the scheme's targets", () => {
    expect(
      [...dependentTargets(project, new Set(["App"]), BUNDLES, MACOS_FILTERS)].toSorted(),
    ).toStrictEqual(["Service", "System Extension", "Widget"]);
  });

  it("leaves out what the scheme lists already", () => {
    expect(
      dependentTargets(project, new Set(["App", "Widget", "Service"]), BUNDLES, MACOS_FILTERS),
    ).toStrictEqual(["System Extension"]);
  });

  it("follows the dependencies an iOS build keeps", () => {
    expect(
      [...dependentTargets(project, new Set(["App"]), BUNDLES, IOS_FILTERS)].toSorted(),
    ).toStrictEqual(["Phone", "Service", "System Extension", "Widget"]);
  });

  it("finds nothing for a scheme of another project", () => {
    expect(dependentTargets(project, new Set(["Elsewhere"]), BUNDLES, MACOS_FILTERS)).toStrictEqual(
      [],
    );
  });
});
