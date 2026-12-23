import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestConsole } from "effect/testing";

import { materializeEnvFile, usesReactNativeConfig } from "./env-materialize";
import { makeOutputModeLayer } from "./output-mode";

const testLayer = Layer.mergeAll(NodeFileSystem.layer, makeOutputModeLayer(false));

const setupProject = (params: {
  readonly packageJson?: string;
  readonly env?: string;
}): { readonly root: string; readonly envPath: string; readonly dispose: () => void } => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "env-materialize-")));
  mkdirSync(root, { recursive: true });
  if (params.packageJson !== undefined) {
    writeFileSync(path.join(root, "package.json"), params.packageJson);
  }
  if (params.env !== undefined) {
    writeFileSync(path.join(root, ".env"), params.env);
  }
  return {
    root,
    envPath: path.join(root, ".env"),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
};

const RNC_PKG = JSON.stringify({
  name: "app",
  dependencies: { "react-native": "0.77.0", "react-native-config": "1.5.5" },
});

describe(usesReactNativeConfig, () => {
  it.effect("true when react-native-config is a dependency", () =>
    Effect.gen(function* () {
      const project = setupProject({ packageJson: RNC_PKG });
      try {
        expect(yield* usesReactNativeConfig(project.root)).toBe(true);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("true when react-native-config is a devDependency", () =>
    Effect.gen(function* () {
      const project = setupProject({
        packageJson: JSON.stringify({ devDependencies: { "react-native-config": "1.5.5" } }),
      });
      try {
        expect(yield* usesReactNativeConfig(project.root)).toBe(true);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("false for a bare project without react-native-config", () =>
    Effect.gen(function* () {
      const project = setupProject({
        packageJson: JSON.stringify({ dependencies: { "react-native": "0.77.0" } }),
      });
      try {
        expect(yield* usesReactNativeConfig(project.root)).toBe(false);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("false when package.json is missing or unparseable", () =>
    Effect.gen(function* () {
      const missing = setupProject({});
      const broken = setupProject({ packageJson: "{ not json" });
      try {
        expect(yield* usesReactNativeConfig(missing.root)).toBe(false);
        expect(yield* usesReactNativeConfig(broken.root)).toBe(false);
      } finally {
        missing.dispose();
        broken.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );
});

describe(materializeEnvFile, () => {
  it.effect("merges decrypted env into an existing .env (server wins, local keys kept)", () =>
    Effect.gen(function* () {
      const project = setupProject({
        packageJson: RNC_PKG,
        env: "APP_ID=com.example.demoapp\nLOCAL_ONLY=keep-me\nAPI_ENDPOINT=https://old.example\n",
      });
      try {
        yield* materializeEnvFile({
          projectRoot: project.root,
          envVars: { API_ENDPOINT: "https://new.example", KLAVIYO_PUBLIC_API_KEY: "pk_123" },
        });
        const env = readFileSync(project.envPath, "utf8");
        // Server value wins on collision.
        expect(env).toContain("API_ENDPOINT=https://new.example");
        expect(env).not.toContain("API_ENDPOINT=https://old.example");
        // New server key appended.
        expect(env).toContain("KLAVIYO_PUBLIC_API_KEY=pk_123");
        // Untouched committed keys preserved.
        expect(env).toContain("APP_ID=com.example.demoapp");
        expect(env).toContain("LOCAL_ONLY=keep-me");
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("writes a value with `$` unchanged, readable by the current user only", () =>
    Effect.gen(function* () {
      const project = setupProject({ packageJson: RNC_PKG, env: "API_PASSWORD=dev\nLAST=1\n" });
      try {
        yield* materializeEnvFile({
          projectRoot: project.root,
          envVars: { API_PASSWORD: "pa$$word$&" },
        });
        expect(readFileSync(project.envPath, "utf8")).toBe("API_PASSWORD=pa$$word$&\nLAST=1\n");
        expect((statSync(project.envPath).mode % 0o1000).toString(8)).toBe("600");
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("leaves out a value with a line break, and names it", () =>
    Effect.gen(function* () {
      const project = setupProject({ packageJson: RNC_PKG, env: "SIGNING_KEY=committed\n" });
      try {
        yield* materializeEnvFile({
          projectRoot: project.root,
          envVars: {
            SIGNING_KEY: "first\nAPI_URL=injected",
            CR: "a\rb",
            // Pasted with its line break, which the reader ignores.
            APP_ID: "com.example.app\n",
          },
        });
        expect(readFileSync(project.envPath, "utf8")).toBe(
          "SIGNING_KEY=committed\nAPP_ID=com.example.app\n",
        );
        const lines = (yield* TestConsole.logLines).join("\n");
        expect(lines).toContain("Left out SIGNING_KEY, CR:");
        expect(lines).toContain("Materialized 1 environment variable(s)");
        expect(lines).not.toContain("injected");
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("fails, and claims nothing, when the .env cannot be written", () =>
    Effect.gen(function* () {
      const project = setupProject({ packageJson: RNC_PKG });
      // A link to itself: neither readable nor writable, for root too.
      symlinkSync(".env", project.envPath);
      try {
        const error = yield* materializeEnvFile({
          projectRoot: project.root,
          envVars: { APP_ID: "com.example.app" },
        }).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "BuildFailedError",
          message: expect.stringContaining(project.envPath),
        });
        expect(yield* TestConsole.logLines).toStrictEqual([]);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("creates .env when missing (react-native-config present)", () =>
    Effect.gen(function* () {
      const project = setupProject({ packageJson: RNC_PKG });
      try {
        yield* materializeEnvFile({
          projectRoot: project.root,
          envVars: { APP_ID: "com.example.demoapp", VERSION_NAME_APP: "6.0.5" },
        });
        const env = readFileSync(project.envPath, "utf8");
        expect(env).toContain("APP_ID=com.example.demoapp");
        expect(env).toContain("VERSION_NAME_APP=6.0.5");
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("no-op for a bare project WITHOUT react-native-config (no stray .env)", () =>
    Effect.gen(function* () {
      const project = setupProject({
        packageJson: JSON.stringify({ dependencies: { "react-native": "0.77.0" } }),
      });
      try {
        yield* materializeEnvFile({
          projectRoot: project.root,
          envVars: { APP_ID: "com.example.demoapp", SECRET: "should-not-be-written" },
        });
        expect(existsSync(project.envPath)).toBe(false);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("no-op when the env set is empty (safe before the vault is populated)", () =>
    Effect.gen(function* () {
      const project = setupProject({ packageJson: RNC_PKG, env: "APP_ID=com.example.demoapp\n" });
      try {
        const before = readFileSync(project.envPath, "utf8");
        yield* materializeEnvFile({ projectRoot: project.root, envVars: {} });
        expect(readFileSync(project.envPath, "utf8")).toBe(before);
      } finally {
        project.dispose();
      }
    }).pipe(Effect.provide(testLayer)),
  );
});
