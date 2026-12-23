import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { explicitXcodeProject, locateIosProject, locatePodfileDir } from "./ios-project-dir";
import { scopedTempDir } from "./test-fake-tools";

import type { XcodeContainerPaths } from "./ios-project-dir";

/** Where a tree of these projects and Podfiles is read, relative to its root. */
const locate = (files: readonly string[], container?: XcodeContainerPaths) =>
  Effect.gen(function* () {
    const root = yield* scopedTempDir;
    yield* Effect.promise(async () => {
      for (const file of files) {
        const full = path.join(root, file);
        await mkdir(path.dirname(full), { recursive: true });
        await (file.endsWith(".xcodeproj") ? mkdir(full) : writeFile(full, ""));
      }
    });
    const { iosDir, projectPath } = yield* locateIosProject(root, container);
    const podsDir = yield* locatePodfileDir(root, container ?? {}, iosDir);
    const relative = (dir: string | undefined) =>
      dir === undefined ? undefined : path.relative(root, dir) || ".";
    return {
      iosDir: relative(iosDir),
      projectPath: relative(projectPath),
      podsDir: relative(podsDir),
    };
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));

const workspace = "App.xcworkspace";

describe(locateIosProject, () => {
  it.effect.each<
    readonly [
      string,
      readonly string[],
      XcodeContainerPaths | undefined,
      Effect.Success<ReturnType<typeof locate>>,
    ]
  >([
    [
      "is ios/ when the profile names no container",
      ["ios/Podfile"],
      undefined,
      { iosDir: "ios", projectPath: undefined, podsDir: "ios" },
    ],
    [
      "is the directory of the project",
      ["ios/Old.xcodeproj"],
      { project: "iosApp/App.xcodeproj" },
      { iosDir: "iosApp", projectPath: "iosApp/App.xcodeproj", podsDir: undefined },
    ],
    [
      "is the directory of a workspace with its project beside it",
      ["iosApp/App.xcodeproj", "iosApp/Podfile", "ios/Old.xcodeproj", "ios/Podfile"],
      { workspace: `iosApp/${workspace}` },
      { iosDir: "iosApp", projectPath: undefined, podsDir: "iosApp" },
    ],
    [
      "is the directory of a workspace whose project is not there yet",
      [],
      { workspace: `iosApp/${workspace}` },
      { iosDir: "iosApp", projectPath: undefined, podsDir: undefined },
    ],
    [
      "looks past the workspace a project embeds",
      [],
      { workspace: "iosApp/App.xcodeproj/project.xcworkspace" },
      { iosDir: "iosApp", projectPath: "iosApp/App.xcodeproj", podsDir: undefined },
    ],
    [
      "is ios/ for a workspace at the root over it",
      ["ios/App.xcodeproj", "ios/Podfile"],
      { workspace },
      { iosDir: "ios", projectPath: undefined, podsDir: "ios" },
    ],
    [
      "is where the named project is, whatever the workspace",
      ["ios/App.xcodeproj", "ios/Podfile"],
      { workspace, project: "ios/App.xcodeproj" },
      { iosDir: "ios", projectPath: "ios/App.xcodeproj", podsDir: "ios" },
    ],
    [
      "leaves the pods with the workspace they write",
      ["Podfile", "iosApp/App.xcodeproj"],
      { workspace, project: "iosApp/App.xcodeproj" },
      { iosDir: "iosApp", projectPath: "iosApp/App.xcodeproj", podsDir: "." },
    ],
  ])("%s", ([, files, container, expected]) =>
    Effect.gen(function* () {
      expect(yield* locate(files, container)).toStrictEqual(expected);
    }),
  );
});

describe(explicitXcodeProject, () => {
  it("is the project the profile names, also next to a workspace", () => {
    const project = "iosApp/App.xcodeproj";
    expect(explicitXcodeProject("/w/app", { project })).toBe("/w/app/iosApp/App.xcodeproj");
    expect(explicitXcodeProject("/w/app", { workspace: "App.xcworkspace", project })).toBe(
      "/w/app/iosApp/App.xcodeproj",
    );
    expect(
      explicitXcodeProject("/w/app", { workspace: "iosApp/App.xcodeproj/project.xcworkspace" }),
    ).toBe("/w/app/iosApp/App.xcodeproj");
  });

  it("is unknown when only a workspace, or nothing, is named", () => {
    expect(explicitXcodeProject("/w/app", { workspace: "iosApp/App.xcworkspace" })).toBeUndefined();
    expect(explicitXcodeProject("/w/app", {})).toBeUndefined();
  });
});
