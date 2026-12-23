import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestConsole } from "effect/testing";

import { applyAndroidVersion } from "./android-version-sync";
import { makeOutputModeLayer } from "./output-mode";

const testLayer = Layer.mergeAll(NodeFileSystem.layer, makeOutputModeLayer(false));

interface Project {
  readonly projectRoot: string;
  readonly gradlePath: string;
  readonly envPath: string;
  readonly dispose: () => void;
}

const setupProject = (buildGradle: string, env?: string, gradleModule = "app"): Project => {
  const projectRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "android-version-")));
  const appDir = path.join(projectRoot, "android", gradleModule);
  mkdirSync(appDir, { recursive: true });
  const gradlePath = path.join(appDir, "build.gradle");
  writeFileSync(gradlePath, buildGradle);
  const envPath = path.join(projectRoot, ".env");
  if (env !== undefined) {
    writeFileSync(envPath, env);
  }
  return {
    projectRoot,
    gradlePath,
    envPath,
    dispose: () => rmSync(projectRoot, { recursive: true, force: true }),
  };
};

const LITERAL_GRADLE = `android {
    defaultConfig {
        applicationId "com.example.app"
        versionCode 16
        versionName "6.0.3"
    }
}
`;

const RN_CONFIG_GRADLE = `android {
    defaultConfig {
        applicationId project.env.get("APP_ID")
        versionCode project.env.get("VERSION_CODE_APP").toInteger()
        versionName project.env.get("VERSION_NAME_APP")
    }
}
`;

describe(applyAndroidVersion, () => {
  it.effect("patches literal versionCode / versionName in build.gradle", () =>
    Effect.gen(function* () {
      const project = setupProject(LITERAL_GRADLE);
      try {
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          versionName: "6.0.4",
          versionCode: "17",
        });
        const gradle = readFileSync(project.gradlePath, "utf8");
        expect(gradle).toContain("versionCode 17");
        expect(gradle).toContain(`versionName "6.0.4"`);
        expect(gradle).not.toContain("versionCode 16");
        expect(gradle).not.toContain(`versionName "6.0.3"`);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("writes react-native-config env keys into .env, leaving build.gradle untouched", () =>
    Effect.gen(function* () {
      const project = setupProject(
        RN_CONFIG_GRADLE,
        "APP_ID=com.example.app\nVERSION_CODE_APP=16\n",
      );
      try {
        const before = readFileSync(project.gradlePath, "utf8");
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          versionName: "6.0.4",
          versionCode: "17",
        });
        const env = readFileSync(project.envPath, "utf8");
        // Existing key is replaced in place; missing key is appended.
        expect(env).toContain("VERSION_CODE_APP=17");
        expect(env).toContain("VERSION_NAME_APP=6.0.4");
        expect(env).not.toContain("VERSION_CODE_APP=16");
        // Unrelated keys are preserved.
        expect(env).toContain("APP_ID=com.example.app");
        // The dynamic gradle is not rewritten.
        expect(readFileSync(project.gradlePath, "utf8")).toBe(before);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("creates .env when react-native-config keys are referenced but no file exists", () =>
    Effect.gen(function* () {
      const project = setupProject(RN_CONFIG_GRADLE);
      try {
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          versionName: "6.0.4",
          versionCode: "17",
        });
        const env = readFileSync(project.envPath, "utf8");
        expect(env).toContain("VERSION_CODE_APP=17");
        expect(env).toContain("VERSION_NAME_APP=6.0.4");
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each<readonly [string, string]>([
    [`versionCode = 16`, `versionCode = 17`],
    [`versionCode=16`, `versionCode=17`],
    [`versionName = "6.0.3"`, `versionName = "6.0.4"`],
    [`versionName='6.0.3'`, `versionName='6.0.4'`],
    [`versionCode = 16 // bump me`, `versionCode = 17 // bump me`],
    [`versionCode 16 /* bump me */`, `versionCode 17 /* bump me */`],
    [`versionCode=16;`, `versionCode=17;`],
    [`defaultConfig { versionCode 16 }`, `defaultConfig { versionCode 17 }`],
    [`versionName "6.0.3"\r\n`, `versionName "6.0.4"\r\n`],
    [`versionCodeOffset = 16`, `versionCodeOffset = 16`],
    [`if (versionCode == 16) {}`, `if (versionCode == 16) {}`],
  ])("keeps the assignment style: %s", ([source, expected]) =>
    Effect.gen(function* () {
      const project = setupProject(source);
      try {
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          versionName: "6.0.4",
          versionCode: "17",
        });
        expect(readFileSync(project.gradlePath, "utf8")).toBe(expected);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([
    `versionCode = 100 * major + minor`,
    `versionCode 100 * major + minor`,
    `versionCode = 16 /* base */ + offset`,
    `versionCode = 1_000`,
    `versionName = "1.0." + n`,
    `versionName "1.0." + n`,
    `versionCode = 100 * project.env.get("MAJOR").toInteger()`,
    `versionName "1.0." + project.env.get("PATCH")`,
    `versionCode project.env.get("CODE").toInteger() * 10`,
    `versionCode project.env.get("CODE").toInteger() - 1`,
    `versionCode (project.env.get("CODE").toInteger() + 1)`,
    `versionCode project.env.get("MAJOR").toInteger() * 1000 + project.env.get("MINOR").toInteger()`,
    `versionName project.env.get("NAME") + "-beta"`,
    `versionName "\${project.env.get("NAME")}" + "-beta"`,
    `versionCode project.env.get("FLAVOR") == "x" ? 5 : 6`,
    `versionCode isCi ? project.env.get("CODE").toInteger() : 5`,
    `versionCode project.env.get("MAJOR")\n  .toInteger() * 1000 + 5`,
    `versionCode project.env.get("MAJOR").toInteger()\n\n  // thousands\n  * 1000`,
    `versionCode (project.env.get("MAJOR").toInteger()\n  * 1000)`,
    `versionCode 1000 *\n  project.env.get("MAJOR").toInteger()`,
    `versionCode 5\n  .plus(1)`,
    `versionName buildName(project.env.get("MAJOR"), project.env.get("MINOR"))`,
    `versionName buildName(project.env.get("NAME"), project.env.get("NAME"))`,
    `versionCode computeCode(project.env.get("MAJOR"))`,
    `versionCode computeCode (project.env.get("MAJOR") ?: "1")`,
    `versionCode project.env.get("MAJOR").toInteger().multiply(1000)`,
    `versionCode project.env.get("MAJOR").with { it.toInteger().multiply(1000) }`,
    `versionCode project.env.get("CODE") == "5" ? project.env.get("CODE").toInteger() : 1`,
    `versionCode project.env.get("CI") ? project.env.get("CODE").toInteger() : 1`,
    `versionName project.env.get("MAJOR").concat(".0")`,
    `versionName "1.0".concat(project.env.get("PATCH"))`,
    // The build takes defaultConfig's value, or a flavor's: it is not told which.
    `defaultConfig { versionCode computeCode() }\nfree { versionCode 3 }`,
    `defaultConfig { versionCode versionCode }\ndef versionCode = 3`,
    `free { versionCode 3 }\npaid { versionCode 4 }`,
    `println "versionCode 3"`,
    // An extra property only holds a value of that name.
    `defaultConfig { ext.versionCode = 44 }`,
    `defaultConfig { ext { versionCode = 44 } }`,
    `versionName 1\ndefaultConfig { ext.versionName = "1.0" }`,
    `// versionCode 3`,
  ])("leaves a computed version alone and warns: %s", (source) =>
    Effect.gen(function* () {
      const project = setupProject(source);
      try {
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          ...(source.startsWith("versionName") ? { versionName: "2.0" } : { versionCode: "17" }),
        });
        expect(readFileSync(project.gradlePath, "utf8")).toBe(source);
        expect(existsSync(project.envPath)).toBe(false);
        const warnings = (yield* TestConsole.warnLines).map(String).join("\n");
        expect(warnings).toContain("Could not locate version");
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each<readonly [string, string, string]>([
    [
      "past a comment that names the field",
      `defaultConfig {\n  // versionCode 1\n  /* versionName "1" } */\n  versionCode 5\n  versionName "5"\n}`,
      `defaultConfig {\n  // versionCode 1\n  /* versionName "1" } */\n  versionCode 17\n  versionName "6.0.4"\n}`,
    ],
    [
      "not in a flavor written before it",
      `free { versionCode 3; versionName "3" }\ndefaultConfig { versionCode 5; versionName "5" }`,
      `free { versionCode 3; versionName "3" }\ndefaultConfig { versionCode 17; versionName "6.0.4" }`,
    ],
    [
      "after a URL and braces in strings",
      `defaultConfig {\n  resValue "string", "url", "https://example.com/}" // {\n  versionCode 5\n  versionName "5"\n}`,
      `defaultConfig {\n  resValue "string", "url", "https://example.com/}" // {\n  versionCode 17\n  versionName "6.0.4"\n}`,
    ],
    [
      "in every branch",
      `defaultConfig {\n  if (ci) { versionCode 5 } else { versionCode 6 }\n  versionName "5"\n}`,
      `defaultConfig {\n  if (ci) { versionCode 17 } else { versionCode 17 }\n  versionName "6.0.4"\n}`,
    ],
    [
      "over an interpolated name",
      `defaultConfig {\n  versionCode 5\n  versionName "\${project.env.get("MAJOR")}.\${patch}"\n}`,
      `defaultConfig {\n  versionCode 17\n  versionName "6.0.4"\n}`,
    ],
  ])("patches defaultConfig %s", ([, source, expected]) =>
    Effect.gen(function* () {
      const project = setupProject(source);
      try {
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          versionName: "6.0.4",
          versionCode: "17",
        });
        expect(readFileSync(project.gradlePath, "utf8")).toBe(expected);
        expect(existsSync(project.envPath)).toBe(false);
        expect(yield* TestConsole.warnLines).toStrictEqual([]);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([
    `versionCode project.env.get("KEY").toInteger() // a + b`,
    `versionCode project.env.get("KEY") as Integer /* a + b */`,
    `versionCode(project.env.get("KEY").toInteger())`,
    `versionCode (project.env.get("KEY") ?: "1").toInteger()`,
    `versionCode Integer.parseInt(project.env.get("KEY"))`,
    `versionCode project.env.get("KEY") ? project.env.get("KEY").toInteger() : 1`,
    `versionCode "\${project.env.get("KEY")}".toInteger()`,
    `versionCode project.env.get("KEY")\n    .toInteger()`,
    `versionCode Integer.parseInt(\n    project.env.get("KEY") ?: "1"\n  )`,
    `versionCode project.env.get("KEY") != null && !project.env.get("KEY").isEmpty() ? project.env.get("KEY").toInteger() : fallback(1, 2)`,
    `versionCode project.env.get("KEY") == null ? 1 : (int) Long.parseLong(project.env.get("KEY").trim())`,
    `versionName project.env.get("KEY") ?: project.env.get("OTHER")`,
    `versionName String.valueOf(project.env.get("KEY") ?: rootProject.ext.get("name"))`,
    `versionName project.env.get("KEY") ?: "1.0-dev"`,
    `versionName "\${project.env.get("KEY")}"`,
  ])("writes the key that holds the whole version: %s", (source) =>
    Effect.gen(function* () {
      const project = setupProject(`defaultConfig {\n  ${source}\n}`);
      try {
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          ...(source.startsWith("versionName") ? { versionName: "17" } : { versionCode: "17" }),
        });
        expect(readFileSync(project.envPath, "utf8")).toContain("KEY=17");
        expect(readFileSync(project.gradlePath, "utf8")).toContain(source);
        expect(yield* TestConsole.warnLines).toStrictEqual([]);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  const FLAVORED = `productFlavors {
  free { applicationIdSuffix ".free" }
  create("pro") { versionCode 9; versionName "3" }
}
defaultConfig { versionCode 5; versionName "1.0" }`;

  const applyToFlavor = (gradle: string, flavor: string | undefined) =>
    Effect.gen(function* () {
      const project = setupProject(gradle);
      try {
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          versionName: "6.0.4",
          versionCode: "17",
          flavor,
        });
        return {
          gradle: readFileSync(project.gradlePath, "utf8"),
          printed: (yield* TestConsole.logLines).map(String).join("\n"),
          warnings: (yield* TestConsole.warnLines).map(String).join("\n"),
        };
      } finally {
        project.dispose();
      }
    });

  it.effect.each(["pro", "Pro"])("applies nothing the built flavor overrides: %s", (flavor) =>
    Effect.gen(function* () {
      const result = yield* applyToFlavor(FLAVORED, flavor);
      expect(result.gradle).toBe(FLAVORED);
      expect(result.printed).not.toContain("Applied");
      expect(result.warnings).toContain(
        "The flavor being built sets its own versionCode / versionName",
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each(["free", "production"])(
    "says nothing about a flavor that is not built: %s",
    (flavor) =>
      Effect.gen(function* () {
        const result = yield* applyToFlavor(FLAVORED, flavor);
        expect(result.gradle).toContain(`defaultConfig { versionCode 17; versionName "6.0.4" }`);
        expect(result.gradle).toContain(`{ versionCode 9; versionName "3" }`);
        expect(result.warnings).toBe("");
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each<readonly [string, string | undefined, string]>([
    ["no flavor is named", undefined, FLAVORED],
    ["the variant combines flavors", "proStore", FLAVORED],
    ["it is the later flavor of the variant", "storePro", FLAVORED],
    ["the block is for every flavor", "free", FLAVORED.replace(`create("pro")`, "all")],
    ["the flavor's name is computed", "free", FLAVORED.replace(`"pro"`, "name")],
  ])("warns that a flavor may win when %s", ([, flavor, gradle]) =>
    Effect.gen(function* () {
      const result = yield* applyToFlavor(gradle, flavor);
      expect(result.gradle).toContain(`defaultConfig { versionCode 17; versionName "6.0.4" }`);
      expect(result.printed).toContain("Applied");
      expect(result.warnings).toContain("A product flavor in ");
      expect(result.warnings).toContain("sets its own versionCode / versionName");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("applies a key that defaultConfig and the built flavor both read", () =>
    Effect.gen(function* () {
      const code = `versionCode project.env.get("CODE").toInteger()`;
      const result = yield* applyToFlavor(
        `defaultConfig { ${code}; versionName "1" }\nproductFlavors { pro { ${code} } }`,
        "pro",
      );
      expect(result.printed).toContain("versionCode=17, versionName=6.0.4");
      expect(result.warnings).toBe("");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("does not patch the only version when it is another flavor's", () =>
    Effect.gen(function* () {
      const gradle = `productFlavors { free {}; pro { versionCode 9; versionName "3" } }`;
      const other = yield* applyToFlavor(gradle, "free");
      expect(other.gradle).toBe(gradle);
      expect(other.warnings).toContain("Could not locate versionCode / versionName");
      const built = yield* applyToFlavor(gradle, "pro");
      expect(built.gradle).toContain(`pro { versionCode 17; versionName "6.0.4" }`);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("leaves an extra property of the same name alone", () =>
    Effect.gen(function* () {
      const result = yield* applyToFlavor(
        `defaultConfig { ext.versionCode = 44; versionCode 5; versionName "5" }`,
        undefined,
      );
      expect(result.gradle).toBe(
        `defaultConfig { ext.versionCode = 44; versionCode 17; versionName "6.0.4" }`,
      );
      expect(result.warnings).toBe("");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("warns about a version that is set again after the block", () =>
    Effect.gen(function* () {
      const block = `defaultConfig { versionCode 5; versionName "5" }`;
      const later = `android.defaultConfig.versionCode = 98`;
      const patched = `defaultConfig { versionCode 17; versionName "6.0.4" }`;
      const after = yield* applyToFlavor(`${block}\n${later}`, undefined);
      expect(after.gradle).toBe(`${patched}\n${later}`);
      expect(after.warnings).toContain("sets versionCode again after the defaultConfig block");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("says nothing about a version that the block replaces", () =>
    Effect.gen(function* () {
      const result = yield* applyToFlavor(
        `android.defaultConfig.versionCode = 98\ndefaultConfig { versionCode 5; versionName "5" }`,
        undefined,
      );
      expect(result.gradle).toContain("defaultConfig { versionCode 17;");
      expect(result.warnings).toBe("");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("writes the definition that react-native-config reads, which is the last", () =>
    Effect.gen(function* () {
      const project = setupProject(
        `defaultConfig { versionCode project.env.get("CODE").toInteger() }`,
        "CODE=3\nAPI=x\nCODE=4\n",
      );
      try {
        yield* applyAndroidVersion({ projectRoot: project.projectRoot, versionCode: "17" });
        expect(readFileSync(project.envPath, "utf8")).toBe("API=x\nCODE=17\n");
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports only the field it applied", () =>
    Effect.gen(function* () {
      const project = setupProject(`defaultConfig {\n  versionCode code()\n  versionName "5"\n}`);
      try {
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          versionName: "6.0.4",
          versionCode: "17",
        });
        const printed = (yield* TestConsole.logLines).map(String).join("\n");
        expect(printed).toContain("(versionName=6.0.4)");
        expect((yield* TestConsole.warnLines).map(String).join("\n")).toContain("versionCode in");
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("patches the profile's Gradle module and leaves a sibling :app alone", () =>
    Effect.gen(function* () {
      const project = setupProject(LITERAL_GRADLE, undefined, "mobile");
      try {
        const appGradle = path.join(project.projectRoot, "android", "app", "build.gradle");
        mkdirSync(path.dirname(appGradle), { recursive: true });
        writeFileSync(appGradle, LITERAL_GRADLE);
        yield* applyAndroidVersion({
          projectRoot: project.projectRoot,
          module: "mobile",
          versionCode: "17",
        });
        expect(readFileSync(project.gradlePath, "utf8")).toContain("versionCode 17");
        expect(readFileSync(appGradle, "utf8")).toBe(LITERAL_GRADLE);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("is a no-op when neither version is provided", () =>
    Effect.gen(function* () {
      const project = setupProject(LITERAL_GRADLE);
      try {
        const before = readFileSync(project.gradlePath, "utf8");
        yield* applyAndroidVersion({ projectRoot: project.projectRoot });
        expect(readFileSync(project.gradlePath, "utf8")).toBe(before);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );
});
