import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import { ProjectNotLinkedError, UpdatePublishError } from "./exit-codes";
import {
  expoSdkVersionFromPackageVersion,
  extractAppVersion,
  extractBuildNumber,
  extractCodeSigningConfig,
  extractProjectId,
  extractRawRuntimeVersion,
  extractSlug,
  getConfigFilePaths,
  readAppMeta,
  readExpoConfig,
} from "./expo-config";
import { writeExpoConfigPatch, writeProjectId } from "./expo-config-write";
import { failureError } from "./test-utils";

import type { ExpoConfig } from "./expo-config";

const writePackageJson = (dir: string): void => {
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "expo-config-test", version: "1.0.0" }, null, 2),
  );
};

// @expo/config requires the project root to be a real path (not a symlink).
// On macOS `os.tmpdir()` resolves to /var/folders/... which is itself a symlink
// to /private/var/folders/... — pass through realpathSync to avoid mismatches.
const makeProjectDir = (prefix: string): string =>
  realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));

const setupStaticProject = (
  config: Record<string, unknown>,
): { readonly dir: string; readonly dispose: () => void } => {
  const dir = makeProjectDir("expo-config-static-");
  writePackageJson(dir);
  writeFileSync(path.join(dir, "app.json"), JSON.stringify(config, null, 2));
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
};

const setupDynamicProject = (
  body: string,
  filename: "app.config.js" | "app.config.ts" = "app.config.js",
): { readonly dir: string; readonly dispose: () => void } => {
  const dir = makeProjectDir("expo-config-dynamic-");
  writePackageJson(dir);
  writeFileSync(path.join(dir, filename), body);
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
};

describe(readExpoConfig, () => {
  it.effect("reads from app.json (static)", () =>
    Effect.gen(function* () {
      const project = setupStaticProject({
        expo: {
          name: "Static App",
          slug: "static-app",
          version: "1.0.0",
          extra: { betterUpdate: { projectId: "proj_static" } },
        },
      });
      const config = yield* readExpoConfig(project.dir).pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(config.name).toBe("Static App");
      expect(config.slug).toBe("static-app");
      expect(config.version).toBe("1.0.0");
      expect(config.extra?.betterUpdate?.projectId).toBe("proj_static");
    }),
  );

  it.effect("reads from app.config.js (dynamic, function form)", () =>
    Effect.gen(function* () {
      const project = setupDynamicProject(
        `module.exports = ({ config }) => ({
          ...config,
          name: "Dynamic App",
          slug: "dynamic-app",
          version: "2.0.0",
          extra: { betterUpdate: { projectId: "proj_dynamic" } },
        });`,
      );
      const config = yield* readExpoConfig(project.dir).pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(config.name).toBe("Dynamic App");
      expect(config.slug).toBe("dynamic-app");
      expect(config.extra?.betterUpdate?.projectId).toBe("proj_dynamic");
    }),
  );

  it.effect("reads from app.config.ts (dynamic, typed ESM default export)", () =>
    Effect.gen(function* () {
      // Type-only imports, annotations, generics and `satisfies` must all be
      // erased before evaluation — the shape a real `app.config.ts` takes.
      const project = setupDynamicProject(
        `import type { ConfigContext, ExpoConfig } from "expo/config";

        interface Extra {
          readonly betterUpdate: { readonly projectId: string };
        }
        const extra = { betterUpdate: { projectId: "proj_ts" } } satisfies Extra;
        const identity = <T,>(value: T): T => value;

        export default ({ config }: ConfigContext): ExpoConfig => ({
          ...config,
          name: identity("TS App"),
          slug: "ts-app",
          version: "3.0.0",
          extra,
        });`,
        "app.config.ts",
      );
      const config = yield* readExpoConfig(project.dir).pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(config.name).toBe("TS App");
      expect(config.slug).toBe("ts-app");
      expect(config.version).toBe("3.0.0");
      expect(config.extra?.betterUpdate?.projectId).toBe("proj_ts");
    }),
  );

  it.effect("re-evaluates app.config.ts on each call so env overlays apply", () =>
    Effect.gen(function* () {
      // `@expo/require-utils` caches a transpiled `.ts` under BOTH the `.ts`
      // path and its `.js` twin; evicting the `.ts` entry must be enough for
      // a fresh evaluation to pick up the new overlay.
      const project = setupDynamicProject(
        `export default (): { name: string; slug: string } => ({
          name: "TsEnvApp",
          slug: process.env.SLUG_FROM_ENV ?? "missing",
        });`,
        "app.config.ts",
      );
      const first = yield* readExpoConfig(project.dir, { SLUG_FROM_ENV: "first" });
      const second = yield* readExpoConfig(project.dir, { SLUG_FROM_ENV: "second" }).pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(first.slug).toBe("first");
      expect(second.slug).toBe("second");
    }),
  );

  it.effect("re-evaluates what the config imports, in a symlinked project too", () =>
    Effect.gen(function* () {
      const project = setupDynamicProject(
        `const { variant } = require("./env");
module.exports = { name: "App", slug: "app-" + variant };
`,
      );
      writeFileSync(
        path.join(project.dir, "env.js"),
        `exports.variant = process.env.EXPO_CONFIG_TEST_VARIANT ?? "unset";\n`,
      );
      const link = `${project.dir}-link`;
      symlinkSync(project.dir, link);
      const slugs = yield* Effect.forEach([project.dir, link], (root) =>
        Effect.all([
          readExpoConfig(root),
          readExpoConfig(root, { EXPO_CONFIG_TEST_VARIANT: "staging" }),
        ]),
      ).pipe(
        Effect.map((pairs) => pairs.flat().map((config) => config.slug)),
        Effect.ensuring(
          Effect.sync(() => {
            rmSync(link, { force: true });
            project.dispose();
          }),
        ),
      );
      expect(slugs).toStrictEqual(["app-unset", "app-staging", "app-unset", "app-staging"]);
    }),
  );

  it.effect("reads an app.json the config requires again after it was changed", () =>
    Effect.gen(function* () {
      const project = setupDynamicProject(
        `const { expo } = require("./app.json");
module.exports = ({ config }) => ({ ...config, extra: { fromRequire: expo.version } });
`,
      );
      writeFileSync(
        path.join(project.dir, "app.json"),
        JSON.stringify({ expo: { name: "App", slug: "app", version: "1.0.0" } }),
      );
      const read = readExpoConfig(project.dir).pipe(
        Effect.map((config) => config.extra?.["fromRequire"]),
      );
      const versions = yield* Effect.gen(function* () {
        const before = yield* read;
        yield* writeExpoConfigPatch(project.dir, { version: "1.0.1" });
        return [before, yield* read];
      }).pipe(Effect.ensuring(Effect.sync(() => project.dispose())));
      expect(versions).toStrictEqual(["1.0.0", "1.0.1"]);
    }),
  );

  it.effect("applies env-var overlay so dynamic configs can read process.env", () =>
    Effect.gen(function* () {
      const project = setupDynamicProject(
        `module.exports = () => ({
          name: "EnvApp",
          slug: process.env.SLUG_FROM_ENV || "missing",
        });`,
      );
      const config = yield* readExpoConfig(project.dir, { SLUG_FROM_ENV: "from-env" }).pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(config.slug).toBe("from-env");
    }),
  );

  it.effect(
    "re-evaluates static-form dynamic configs on each call (no require.cache stickiness)",
    () =>
      Effect.gen(function* () {
        // Static-form (`module.exports = {...}`) reads `process.env` at module
        // load time. Without cache eviction the second readExpoConfig would
        // return the first-load object verbatim, ignoring the new overlay.
        const project = setupDynamicProject(
          `module.exports = {
          name: "StaticForm",
          slug: process.env.SLUG_FROM_ENV || "missing",
        };`,
        );
        const first = yield* readExpoConfig(project.dir, { SLUG_FROM_ENV: "first" });
        const second = yield* readExpoConfig(project.dir, { SLUG_FROM_ENV: "second" }).pipe(
          Effect.ensuring(Effect.sync(() => project.dispose())),
        );
        expect(first.slug).toBe("first");
        expect(second.slug).toBe("second");
      }),
  );

  it.effect("fails with ProjectNotLinkedError when projectRoot has no package.json", () =>
    Effect.gen(function* () {
      const dir = makeProjectDir("expo-config-no-pkg-");
      const exit = yield* readExpoConfig(dir).pipe(
        Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)).toBeInstanceOf(ProjectNotLinkedError);
      }
    }),
  );
});

describe(extractProjectId, () => {
  it.effect("returns the projectId when present", () =>
    Effect.gen(function* () {
      const id = yield* extractProjectId({
        extra: { betterUpdate: { projectId: "proj_abc" } },
      });
      expect(id).toBe("proj_abc");
    }),
  );

  it.effect("fails when projectId is missing", () =>
    Effect.gen(function* () {
      const exit = yield* extractProjectId({}).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)).toBeInstanceOf(ProjectNotLinkedError);
      }
    }),
  );
});

describe(extractSlug, () => {
  it.effect("returns the slug when present", () =>
    Effect.gen(function* () {
      const slug = yield* extractSlug({ slug: "my-app" });
      expect(slug).toBe("my-app");
    }),
  );

  it.effect("fails when slug is missing", () =>
    Effect.gen(function* () {
      const exit = yield* extractSlug({}).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});

describe(writeProjectId, () => {
  it.effect("writes projectId to a static app.json (success)", () =>
    Effect.gen(function* () {
      const project = setupStaticProject({
        expo: { name: "App", slug: "app", version: "1.0.0" },
      });
      const result = yield* writeProjectId(project.dir, "proj_new").pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(result.type).toBe("success");
      expect(result.configPath).toMatch(/app\.json$/);
    }),
  );

  it.effect.each<readonly [string, string]>([
    ["comments", '{\n  // keep\n  "expo": { "name": "App", "slug": "app" }\n}\n'],
    [
      "a number a JS number cannot hold",
      '{ "expo": { "name": "App", "slug": "app", "extra": { "id": 7123456789012345678 } } }',
    ],
  ])("leaves an app.json with %s alone and says what to add", ([, content]) =>
    Effect.gen(function* () {
      const project = setupStaticProject({});
      const file = path.join(project.dir, "app.json");
      writeFileSync(file, content);
      const [error, after] = yield* writeProjectId(project.dir, "proj_new").pipe(
        Effect.flip,
        Effect.map((failure) => [failure, readFileSync(file, "utf8")] as const),
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(error).toBeInstanceOf(ProjectNotLinkedError);
      expect(error.message).toContain("app.json was not changed");
      expect(error.message).toContain('extra: { betterUpdate: { projectId: "proj_new" } }');
      expect(after).toBe(content);
    }),
  );

  it.effect("accepts an app.json with comments that already holds the project id", () =>
    Effect.gen(function* () {
      const project = setupStaticProject({});
      const content =
        '{ "expo": { "extra": { "betterUpdate": { "projectId": "proj_1" } } } } // linked by hand\n';
      const file = path.join(project.dir, "app.json");
      writeFileSync(file, content);
      const after = yield* writeProjectId(project.dir, "proj_1").pipe(
        Effect.map((result) => ({ result, content: readFileSync(file, "utf8") })),
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(after).toStrictEqual({ result: { type: "success", configPath: file }, content });
    }),
  );

  it.effect("fails with ProjectNotLinkedError when only a dynamic config exists", () =>
    Effect.gen(function* () {
      const project = setupDynamicProject(
        `module.exports = () => ({ name: "DynOnly", slug: "dyn-only" });`,
      );
      const exit = yield* writeProjectId(project.dir, "proj_dyn").pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const err = failureError(exit);
        expect(err).toBeInstanceOf(ProjectNotLinkedError);
        expect(err!.message).toContain("manually");
        expect(err!.message).toContain("proj_dyn");
      }
    }),
  );
});

describe(readAppMeta, () => {
  it.effect("returns rawRuntimeVersion=undefined when runtimeVersion is null", () =>
    Effect.gen(function* () {
      // typeof null === "object" — without an explicit guard, downstream
      // resolveRuntimeVersion would destructure null and crash.
      const config = {
        ios: { bundleIdentifier: "com.example" },
        runtimeVersion: null,
      } as unknown as ExpoConfig;
      const meta = yield* readAppMeta(config, "ios");
      expect(meta.rawRuntimeVersion).toBeUndefined();
    }),
  );

  it.effect("returns the policy object when runtimeVersion has a policy", () =>
    Effect.gen(function* () {
      const meta = yield* readAppMeta(
        {
          android: { package: "com.example" },
          runtimeVersion: { policy: "appVersion" },
        },
        "android",
      );
      expect(meta.rawRuntimeVersion).toStrictEqual({ policy: "appVersion" });
    }),
  );

  it.effect("prefers per-platform ios.version over top-level version (EAS parity)", () =>
    Effect.gen(function* () {
      const meta = yield* readAppMeta(
        {
          version: "1.0.0",
          ios: { bundleIdentifier: "com.example", version: "9.9.9" },
        },
        "ios",
      );
      expect(meta.appVersion).toBe("9.9.9");
    }),
  );
});

describe(extractBuildNumber, () => {
  it("reads the spelling each platform documents", () => {
    const config: ExpoConfig = { ios: { buildNumber: "41" }, android: { versionCode: 41 } };
    expect(extractBuildNumber(config, "ios")).toBe("41");
    expect(extractBuildNumber(config, "android")).toBe("41");
  });

  it("accepts the swapped spellings hand-written app.json files carry", () => {
    // Neither slot is validated by Expo at read time, so a numeric
    // ios.buildNumber / string android.versionCode both reach us in practice.
    const config = {
      ios: { buildNumber: 41 },
      android: { versionCode: "41" },
    } as unknown as ExpoConfig;
    expect(extractBuildNumber(config, "ios")).toBe("41");
    expect(extractBuildNumber(config, "android")).toBe("41");
  });

  it("returns undefined when the slot is absent", () => {
    expect(extractBuildNumber({}, "ios")).toBeUndefined();
    expect(extractBuildNumber({}, "android")).toBeUndefined();
  });
});

describe(extractRawRuntimeVersion, () => {
  it("prefers ios.runtimeVersion over the top-level runtimeVersion (EAS parity)", () => {
    const config: ExpoConfig = {
      runtimeVersion: "1.0.0",
      ios: { bundleIdentifier: "com.example", runtimeVersion: { policy: "fingerprint" } },
    };
    expect(extractRawRuntimeVersion(config, "ios")).toStrictEqual({ policy: "fingerprint" });
  });

  it("prefers android.runtimeVersion over the top-level runtimeVersion", () => {
    const config: ExpoConfig = {
      runtimeVersion: { policy: "appVersion" },
      android: { package: "com.example", runtimeVersion: "2.0.0" },
    };
    expect(extractRawRuntimeVersion(config, "android")).toBe("2.0.0");
  });

  it("falls back to the top-level runtimeVersion when the platform has none", () => {
    const config: ExpoConfig = {
      runtimeVersion: { policy: "sdkVersion" },
      ios: { bundleIdentifier: "com.example" },
    };
    expect(extractRawRuntimeVersion(config, "ios")).toStrictEqual({ policy: "sdkVersion" });
  });

  it("does not leak the other platform's per-platform runtimeVersion", () => {
    const config: ExpoConfig = {
      runtimeVersion: "top",
      ios: { bundleIdentifier: "com.example", runtimeVersion: "ios-only" },
    };
    // android has no per-platform override → top-level wins, not the ios value.
    expect(extractRawRuntimeVersion(config, "android")).toBe("top");
  });
});

describe(extractAppVersion, () => {
  it("prefers the per-platform version", () => {
    expect(extractAppVersion({ version: "1.0.0", android: { version: "3.0.0" } }, "android")).toBe(
      "3.0.0",
    );
  });

  it("falls back to the top-level version", () => {
    expect(extractAppVersion({ version: "1.0.0" }, "ios")).toBe("1.0.0");
  });

  it("returns undefined when neither is set", () => {
    expect(extractAppVersion({}, "ios")).toBeUndefined();
  });
});

describe(extractCodeSigningConfig, () => {
  const extract = (keyid: string) =>
    extractCodeSigningConfig({
      name: "App",
      slug: "app",
      updates: {
        codeSigningCertificate: "./cert.pem",
        codeSigningMetadata: { keyid, alg: "rsa-v1_5-sha256" },
      },
    });

  it.effect("keeps a keyid that the signature header can carry", () =>
    Effect.gen(function* () {
      expect(yield* extract(String.raw`release "key" \ 2026~`)).toMatchObject({
        keyid: String.raw`release "key" \ 2026~`,
      });
    }),
  );

  it.effect.each(["khóa", "main\nroot", "main\u007F"])("refuses the keyid %j", (keyid) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(extract(keyid));
      expect(error).toBeInstanceOf(UpdatePublishError);
      expect(error.message).toContain("updates.codeSigningMetadata.keyid");
    }),
  );
});

describe(expoSdkVersionFromPackageVersion, () => {
  it("reduces a patch version to major.0.0 (matching getExpoSDKVersionFromPackage)", () => {
    expect(expoSdkVersionFromPackageVersion("52.0.11")).toBe("52.0.0");
  });

  it("keeps an already-clean major version", () => {
    expect(expoSdkVersionFromPackageVersion("51.0.0")).toBe("51.0.0");
  });

  it("returns undefined for an empty version string", () => {
    expect(expoSdkVersionFromPackageVersion("")).toBeUndefined();
  });
});

describe(getConfigFilePaths, () => {
  it.effect("returns staticConfigPath for app.json projects", () =>
    Effect.gen(function* () {
      const project = setupStaticProject({ expo: { slug: "x" } });
      const paths = yield* getConfigFilePaths(project.dir).pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(paths.staticConfigPath).toMatch(/app\.json$/);
      expect(paths.dynamicConfigPath).toBeNull();
    }),
  );

  it.effect("returns dynamicConfigPath for app.config.js projects", () =>
    Effect.gen(function* () {
      const project = setupDynamicProject(`module.exports = () => ({ slug: "x" });`);
      const paths = yield* getConfigFilePaths(project.dir).pipe(
        Effect.ensuring(Effect.sync(() => project.dispose())),
      );
      expect(paths.dynamicConfigPath).toMatch(/app\.config\.js$/);
      expect(paths.staticConfigPath).toBeNull();
    }),
  );
});
