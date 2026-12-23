import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { applyTargetSigning } from "./ios-codesign-pbxproj";
import { renderPbxproj } from "./test-pbxproj";

const setupProject = (
  pbxproj: string,
): { readonly iosDir: string; readonly pbxprojPath: string; readonly dispose: () => void } => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "codesign-pbxproj-")));
  const iosDir = path.join(root, "ios");
  const projectDir = path.join(iosDir, "MyApp.xcodeproj");
  mkdirSync(projectDir, { recursive: true });
  const pbxprojPath = path.join(projectDir, "project.pbxproj");
  writeFileSync(pbxprojPath, pbxproj);
  return { iosDir, pbxprojPath, dispose: () => rmSync(root, { recursive: true, force: true }) };
};

const pbxprojWithExtension = `// !$*UTF8*$!
{
\tarchiveVersion = 1;
\tclasses = {
\t};
\tobjectVersion = 56;
\tobjects = {

/* Begin PBXNativeTarget section */
\t\tA001 /* MyApp */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = B001;
\t\t\tbuildPhases = ();
\t\t\tbuildRules = ();
\t\t\tdependencies = ();
\t\t\tname = MyApp;
\t\t\tproductName = MyApp;
\t\t\tproductReference = C001;
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
\t\tA002 /* NotificationService */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = B002;
\t\t\tbuildPhases = ();
\t\t\tbuildRules = ();
\t\t\tdependencies = ();
\t\t\tname = NotificationService;
\t\t\tproductName = NotificationService;
\t\t\tproductReference = C002;
\t\t\tproductType = "com.apple.product-type.app-extension";
\t\t};
/* End PBXNativeTarget section */

/* Begin XCConfigurationList section */
\t\tB001 = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\tD002 /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
\t\tB002 = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\tD004 /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t};
/* End XCConfigurationList section */

/* Begin XCBuildConfiguration section */
\t\tD002 /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "com.example.app";
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tPROVISIONING_PROFILE = "00000000-0000-0000-0000-000000000000";
\t\t\t\t"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Development";
\t\t\t};
\t\t\tname = Release;
\t\t};
\t\tD004 /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "com.example.app.notification";
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t};
\t\t\tname = Release;
\t\t};
/* End XCBuildConfiguration section */
\t};
\trootObject = R001;
}
`;

describe(applyTargetSigning, () => {
  it.effect("writes per-target Manual signing into Release configs and clears legacy keys", () =>
    Effect.gen(function* () {
      const project = setupProject(pbxprojWithExtension);
      try {
        yield* applyTargetSigning({
          iosDir: project.iosDir,
          entries: [
            {
              targetName: "MyApp",
              buildConfigurationUuids: ["D002"],
              settings: {
                teamId: "ABC1234567",
                signingIdentity: "Apple Distribution",
                profileSpecifier: "MyApp APP_STORE 12345",
              },
            },
            {
              targetName: "NotificationService",
              buildConfigurationUuids: ["D004"],
              settings: {
                teamId: "ABC1234567",
                signingIdentity: "Apple Distribution",
                profileSpecifier: "NotificationService APP_STORE 67890",
              },
            },
          ],
        });

        const written = readFileSync(project.pbxprojPath, "utf8");

        // App target — Release config: Manual signing + profile, legacy + SDK-conditional cleared.
        expect(written).toMatch(/D002 \/\* Release \*\/ = \{[\s\S]*?CODE_SIGN_STYLE = Manual;/u);
        expect(written).toContain(`DEVELOPMENT_TEAM = "ABC1234567";`);
        expect(written).toContain(`PROVISIONING_PROFILE_SPECIFIER = "MyApp APP_STORE 12345";`);
        expect(written).not.toContain("PROVISIONING_PROFILE =");
        expect(written).not.toContain("CODE_SIGN_IDENTITY[sdk=iphoneos*]");

        // Extension target — Release config: its own profile specifier.
        expect(written).toContain(
          `PROVISIONING_PROFILE_SPECIFIER = "NotificationService APP_STORE 67890";`,
        );
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("writes version settings only into entries that carry them (selective per-entry)", () =>
    Effect.gen(function* () {
      const project = setupProject(pbxprojWithExtension);
      try {
        yield* applyTargetSigning({
          iosDir: project.iosDir,
          entries: [
            {
              targetName: "MyApp",
              buildConfigurationUuids: ["D002"],
              settings: {
                teamId: "ABC1234567",
                signingIdentity: "Apple Distribution",
                profileSpecifier: "MyApp APP_STORE 12345",
              },
              versions: { marketingVersion: "6.0.4", currentProjectVersion: "17" },
            },
            {
              targetName: "NotificationService",
              buildConfigurationUuids: ["D004"],
              settings: {
                teamId: "ABC1234567",
                signingIdentity: "Apple Distribution",
                profileSpecifier: "NotificationService APP_STORE 67890",
              },
            },
          ],
        });

        const written = readFileSync(project.pbxprojPath, "utf8");

        // Main app target (D002) gets the version settings, emitted unquoted.
        expect(written).toMatch(/D002 \/\* Release \*\/ = \{[\s\S]*?MARKETING_VERSION = 6\.0\.4;/u);
        expect(written).toMatch(
          /D002 \/\* Release \*\/ = \{[\s\S]*?CURRENT_PROJECT_VERSION = 17;/u,
        );
        // Extension target (D004) keeps its own version (none injected here).
        expect(written).not.toMatch(
          /D004 \/\* Release \*\/ = \{[\s\S]*?MARKETING_VERSION = 6\.0\.4;/u,
        );
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("is idempotent — running twice produces the same file contents", () =>
    Effect.gen(function* () {
      const project = setupProject(pbxprojWithExtension);
      try {
        const entries = [
          {
            targetName: "MyApp",
            buildConfigurationUuids: ["D002"],
            settings: {
              teamId: "ABC1234567",
              signingIdentity: "Apple Distribution",
              profileSpecifier: "MyApp APP_STORE 12345",
            },
          },
        ] as const;

        yield* applyTargetSigning({ iosDir: project.iosDir, entries });
        const first = readFileSync(project.pbxprojPath, "utf8");
        yield* applyTargetSigning({ iosDir: project.iosDir, entries });
        const second = readFileSync(project.pbxprojPath, "utf8");

        expect(second).toBe(first);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("keeps numbers that a JS number cannot hold, and keys that end in _comment", () =>
    Effect.gen(function* () {
      const script = String.raw`shellScript = "a = 1;\nb = 007;\nc_comment = 1;\n\"c\" = 008;";`;
      const project = setupProject(
        pbxprojWithExtension.replace(
          'PRODUCT_BUNDLE_IDENTIFIER = "com.example.app";',
          `PRODUCT_BUNDLE_IDENTIFIER = "com.example.app";
SOCIAL_APP_ID = 7123456789012345678;
SUPPORT_PHONE = 0800123456;
RELEASE_comment = keep;
SDK_IDS = (0042, 7, 9007199254740993);
TARGETED_DEVICE_FAMILY = 1;
SWIFT_VERSION = 5.0;
${script}`,
        ),
      );
      try {
        yield* applyTargetSigning({
          iosDir: project.iosDir,
          entries: [
            {
              targetName: "MyApp",
              buildConfigurationUuids: ["D002"],
              settings: { teamId: "ABC1234567", signingIdentity: "Id", profileSpecifier: "New" },
            },
          ],
        });
        const written = readFileSync(project.pbxprojPath, "utf8");
        for (const line of [
          'SOCIAL_APP_ID = "7123456789012345678";',
          'SUPPORT_PHONE = "0800123456";',
          '"RELEASE_comment" = keep;',
          '"0042",',
          '"9007199254740993",',
          "TARGETED_DEVICE_FAMILY = 1;",
          "SWIFT_VERSION = 5.0;",
          script,
        ]) {
          expect(written).toContain(line);
        }
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("clears conditional settings that would win over the written ones", () =>
    Effect.gen(function* () {
      const settings = {
        PRODUCT_BUNDLE_IDENTIFIER: "com.example.app",
        "CODE_SIGN_IDENTITY[sdk=macosx*]": "Mac Developer",
        "CODE_SIGN_STYLE[sdk=iphoneos*]": "Automatic",
        "DEVELOPMENT_TEAM[sdk=iphoneos*]": "OLDTEAM123",
        "PROVISIONING_PROFILE[sdk=iphoneos*]": "00000000-0000-0000-0000-000000000000",
        "PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]": "match AppStore com.example.app",
        "MARKETING_VERSION[sdk=iphoneos*]": "0.9",
        "CURRENT_PROJECT_VERSION[sdk=iphoneos*]": "9",
        "OTHER_LDFLAGS[sdk=iphoneos*]": "-ObjC",
      };
      const project = setupProject(renderPbxproj([{ name: "App", type: "application", settings }]));
      const sign = (versions: { readonly marketingVersion?: string }) =>
        applyTargetSigning({
          iosDir: project.iosDir,
          entries: [
            {
              targetName: "App",
              buildConfigurationUuids: ["RELEASE_App"],
              settings: { teamId: "ABCDE12345", signingIdentity: "Id", profileSpecifier: "New" },
              versions,
            },
          ],
        }).pipe(
          Effect.map(() =>
            [...readFileSync(project.pbxprojPath, "utf8").matchAll(/"(?<key>\w+\[.*?\])"/gu)].map(
              (match) => match.groups?.["key"],
            ),
          ),
        );
      try {
        expect(yield* sign({})).toStrictEqual([
          "MARKETING_VERSION[sdk=iphoneos*]",
          "CURRENT_PROJECT_VERSION[sdk=iphoneos*]",
          "OTHER_LDFLAGS[sdk=iphoneos*]",
        ]);
        expect(yield* sign({ marketingVersion: "1.0" })).toStrictEqual([
          "CURRENT_PROJECT_VERSION[sdk=iphoneos*]",
          "OTHER_LDFLAGS[sdk=iphoneos*]",
        ]);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
