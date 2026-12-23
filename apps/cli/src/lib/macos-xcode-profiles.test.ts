import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";

import {
  installXcodeProfiles,
  readXcodeTargets,
  selectXcodeProfiles,
} from "./macos-xcode-profiles";
import { buildPlistXml } from "./plist";
import { fakeTools, quietServices, scopedTempDir } from "./test-fake-tools";
import { discoverTargetConfigurations } from "./xcode-targets";

// The real ones are the account's own, which a test must not touch.
const dirs = vi.hoisted(() => ({ mobileDevice: "", userData: "" }));
vi.mock(import("./xcode-profile-dirs"), () => ({ xcodeProfileDirectories: () => dirs }));

const TYPES = {
  App: "application",
  Extension: "system-extension",
  Service: "xpc-service",
} as const;

/** The parser files objects by these comments, as Xcode writes them. */
const section = (name: string, objects: readonly string[]) =>
  [`/* Begin ${name} section */`, ...objects, `/* End ${name} section */`].join("\n");

/** An app depending on a system extension and an XPC service whose bundle id is in an xcconfig. */
const PBXPROJ = `// !$*UTF8*$!
{
archiveVersion = 1;
classes = {
};
objectVersion = 77;
objects = {
${section(
  "PBXNativeTarget",
  Object.entries(TYPES).map(
    ([name, type]) => `T${name} /* ${name} */ = {
isa = PBXNativeTarget;
buildConfigurationList = L${name};
buildPhases = ();
buildRules = ();
dependencies = (${name === "App" ? "DExtension /* PBXTargetDependency */, DService /* PBXTargetDependency */," : ""});
name = ${name};
productName = ${name};
productReference = P${name};
productType = "com.apple.product-type.${type}";
};`,
  ),
)}
${section(
  "PBXTargetDependency",
  ["Extension", "Service"].map(
    (name) => `D${name} /* PBXTargetDependency */ = {
isa = PBXTargetDependency;
target = T${name} /* ${name} */;
};`,
  ),
)}
${section(
  "XCConfigurationList",
  Object.keys(TYPES).map(
    (name) => `L${name} /* List */ = {
isa = XCConfigurationList;
buildConfigurations = (C${name} /* Release */,);
defaultConfigurationIsVisible = 0;
defaultConfigurationName = Release;
};`,
  ),
)}
${section(
  "XCBuildConfiguration",
  Object.keys(TYPES).map(
    (name) => `C${name} /* Release */ = {
isa = XCBuildConfiguration;
buildSettings = {
${name === "Service" ? "SDKROOT = macosx" : `PRODUCT_BUNDLE_IDENTIFIER = "com.example.${name}"`};
};
name = Release;
};`,
  ),
)}
};
rootObject = R001;
}
`;

const makeProject = Effect.gen(function* () {
  const root = yield* scopedTempDir;
  yield* Effect.promise(async () => {
    await mkdir(path.join(root, "App.xcodeproj"));
    await writeFile(path.join(root, "App.xcodeproj", "project.pbxproj"), PBXPROJ);
    await writeFile(
      path.join(root, "Extension.entitlements"),
      buildPlistXml({
        "com.apple.developer.networking.networkextension": ["packet-tunnel-provider"],
      }),
    );
  });
  return root;
});

const settings = (target: string, buildSettings: Readonly<Record<string, string>>) => ({
  target,
  buildSettings: {
    PRODUCT_BUNDLE_IDENTIFIER: `com.example.${target}`,
    SUPPORTED_PLATFORMS: "macosx",
    ...buildSettings,
  },
});

describe(readXcodeTargets, () => {
  it.effect("reads the extensions a scheme that lists only the app builds", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const projectDir = yield* makeProject;
        const tools = yield* fakeTools({
          xcodebuild:
            'echo "$*" >> "$TOOL_DIR/calls"\ncase "$*" in *-scheme*) cat "$TOOL_DIR/scheme" ;; *) cat "$TOOL_DIR/targets" ;; esac',
        });
        yield* Effect.promise(async () => {
          await writeFile(
            path.join(tools, "scheme"),
            JSON.stringify([settings("App", { WRAPPER_EXTENSION: "app" })]),
          );
          const extension = settings("Extension", {
            WRAPPER_EXTENSION: "systemextension",
            CODE_SIGN_ENTITLEMENTS: "Extension.entitlements",
            SRCROOT: projectDir,
          });
          await writeFile(
            path.join(tools, "targets"),
            JSON.stringify([
              extension,
              extension,
              settings("Service", { WRAPPER_EXTENSION: "xpc", SUPPORTED_PLATFORMS: "iphoneos" }),
            ]),
          );
        });
        const targets = yield* readXcodeTargets({
          containerFlag: "-project",
          containerPath: path.join(projectDir, "App.xcodeproj"),
          projectDir,
          scheme: "App",
          configuration: "Release",
          env: { PATH: process.env["PATH"] ?? "" },
        });
        expect(targets).toMatchObject([
          { targetName: "App", bundleId: "com.example.App", entitlements: undefined },
          {
            targetName: "Extension",
            bundleId: "com.example.Extension",
            entitlements: {
              "com.apple.developer.networking.networkextension": ["packet-tunnel-provider"],
            },
          },
        ]);
        const calls = yield* Effect.promise(async () =>
          readFile(path.join(tools, "calls"), "utf8"),
        );
        expect(calls).toContain("-target Extension -target Service");
      }),
    ).pipe(Effect.provide(quietServices)),
  );
});

describe(selectXcodeProfiles, () => {
  const select = (projectDir: string, profileNamesByTarget: ReadonlyMap<string, string>) =>
    selectXcodeProfiles({
      projectDir,
      configuration: "Release",
      teamId: "ABCDE12345",
      identityName: "Developer ID Application: Example Corp (ABCDE12345)",
      profileNamesByTarget,
    });

  it.effect("selects a system extension's profile", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const projectDir = yield* makeProject;
        yield* select(projectDir, new Map([["Extension", "Extension profile"]]));
        const pbxproj = yield* Effect.promise(async () =>
          readFile(path.join(projectDir, "App.xcodeproj", "project.pbxproj"), "utf8"),
        );
        expect(pbxproj.match(/PROVISIONING_PROFILE_SPECIFIER = "[^"]*"/gu)).toStrictEqual([
          'PROVISIONING_PROFILE_SPECIFIER = ""',
          'PROVISIONING_PROFILE_SPECIFIER = "Extension profile"',
          'PROVISIONING_PROFILE_SPECIFIER = ""',
        ]);
      }),
    ).pipe(Effect.provide(quietServices)),
  );

  it.effect("fails naming a target it cannot find", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          select(yield* makeProject, new Map([["Elsewhere", "Some profile"]])),
        );
        expect(error).toMatchObject({ _tag: "XcodeProjectError" });
        expect(error.message).toContain('"Elsewhere"');
      }),
    ).pipe(Effect.provide(quietServices)),
  );

  it.effect("leaves the default product types to those the iOS build signs", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const targets = yield* discoverTargetConfigurations({
          iosDir: yield* makeProject,
          configurationName: "Release",
        });
        expect(targets.map((target) => target.targetName)).toStrictEqual(["App"]);
      }),
    ).pipe(Effect.provide(quietServices)),
  );
});

describe(installXcodeProfiles, () => {
  it.effect("leaves a concurrent build's copies in place", () =>
    Effect.gen(function* () {
      const root = yield* scopedTempDir;
      dirs.mobileDevice = path.join(root, "mobile-device");
      dirs.userData = path.join(root, "user-data");
      const profile = path.join(root, "source");
      yield* Effect.promise(async () => writeFile(profile, "profile"));
      const list = Effect.promise(async () =>
        Promise.all([dirs.mobileDevice, dirs.userData].map(async (dir) => readdir(dir))),
      );
      const [first, second] = [yield* Scope.make(), yield* Scope.make()];
      const install = installXcodeProfiles([{ path: profile, uuid: "uuid-1" }]);

      yield* install.pipe(Effect.provideService(Scope.Scope, first));
      yield* install.pipe(Effect.provideService(Scope.Scope, second));
      yield* Scope.close(first, Exit.void);
      const left = yield* list;
      expect(left.map((names) => names.length)).toStrictEqual([1, 1]);

      yield* Scope.close(second, Exit.void);
      expect(yield* list).toStrictEqual([[], []]);
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );
});
