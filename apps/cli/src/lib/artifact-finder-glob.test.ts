import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import type { FileSystem } from "effect";

import { findAndroidArtifact, findArtifactByGlob, findBundleByGlob } from "./artifact-finder";

const makeDir = (): { readonly dir: string; readonly dispose: () => void } => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "artifact-glob-")));
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
};

const write = (dir: string, rel: string): void => {
  const full = path.join(dir, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, "x");
};

describe(findArtifactByGlob, () => {
  it.effect("resolves a literal relative path", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      write(dir, "dist/app.aab");
      const found = yield* findArtifactByGlob({ baseDir: dir, pattern: "dist/app.aab" }).pipe(
        Effect.ensuring(Effect.sync(dispose)),
      );
      expect(found).toBe(path.join(dir, "dist/app.aab"));
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("matches a recursive glob by extension", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      write(dir, "app/build/outputs/bundle/release/app-release.aab");
      const found = yield* findArtifactByGlob({ baseDir: dir, pattern: "**/*.aab" }).pipe(
        Effect.ensuring(Effect.sync(dispose)),
      );
      expect(found.endsWith("app-release.aab")).toBe(true);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("scopes the search to the glob's fixed leading directory", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      write(dir, "build/MyApp.ipa");
      write(dir, "other/Decoy.ipa");
      const found = yield* findArtifactByGlob({ baseDir: dir, pattern: "build/*.ipa" }).pipe(
        Effect.ensuring(Effect.sync(dispose)),
      );
      expect(found).toBe(path.join(dir, "build/MyApp.ipa"));
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("fails when nothing matches", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      const result = yield* findArtifactByGlob({ baseDir: dir, pattern: "**/*.aab" }).pipe(
        Effect.result,
        Effect.ensuring(Effect.sync(dispose)),
      );
      expect(result._tag).toBe("Failure");
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

const BUILD_START_MS = Date.UTC(2026, 0, 1);

/** Write files (path to seconds after the build start) and run `find` on their directory. */
const inTree = <Value, Err>(
  files: Readonly<Record<string, number>>,
  find: (dir: string) => Effect.Effect<Value, Err, FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const { dir, dispose } = makeDir();
    for (const [file, seconds] of Object.entries(files)) {
      write(dir, file);
      const date = new Date(BUILD_START_MS + seconds * 1000);
      utimesSync(path.join(dir, file), date, date);
    }
    return yield* find(dir).pipe(Effect.ensuring(Effect.sync(dispose)));
  }).pipe(Effect.provide(NodeFileSystem.layer));

/** The found path relative to `baseDir`, or the error message. */
const relative = (dir: string, found: ReturnType<typeof findBundleByGlob>) =>
  found.pipe(
    Effect.map((full) => path.relative(dir, full)),
    Effect.catch((error) => Effect.succeed(error.message)),
  );

const findFile = (pattern: string) => (dir: string) =>
  relative(dir, findArtifactByGlob({ baseDir: dir, pattern, minMtimeMs: BUILD_START_MS }));

const findBundle = (pattern: string) => (dir: string) =>
  relative(dir, findBundleByGlob({ baseDir: dir, pattern, minMtimeMs: BUILD_START_MS }));

describe("artifactPath matching", () => {
  it.effect("ignores a newer file of the same extension the name does not match", () =>
    Effect.gen(function* () {
      const files = { "out/a/app-release.apk": 1, "out/b/app-debug-androidTest.apk": 9 };
      expect(yield* inTree(files, findFile("out/**/*-release.apk"))).toBe("out/a/app-release.apk");
    }),
  );

  it.effect("takes the newest of several matches, and expands braces", () =>
    Effect.gen(function* () {
      const files = { "dist/app.apk": 1, "dist/app.aab": 2, "dist/app.txt": 9 };
      expect(yield* inTree(files, findFile("dist/*.{apk,aab}"))).toBe("dist/app.aab");
    }),
  );

  it.effect("accepts an absolute glob", () =>
    Effect.gen(function* () {
      const found = yield* inTree({ "out/app.ipa": 1 }, (dir) =>
        findFile(path.join(dir, "out/*.ipa"))(dir),
      );
      expect(found).toBe("out/app.ipa");
    }),
  );

  it.effect("skips node_modules", () =>
    Effect.gen(function* () {
      const files = { "out/app.aab": 1, "node_modules/lib/sample.aab": 9 };
      expect(yield* inTree(files, findFile("**/*.aab"))).toBe("out/app.aab");
    }),
  );

  it.effect.each(["out/app.apk", "out/*.apk"])(
    "rejects a file left by an earlier build: %s",
    (pattern) =>
      Effect.gen(function* () {
        expect(yield* inTree({ "out/app.apk": -60 }, findFile(pattern))).toContain(
          "exists but was not written by this build",
        );
        expect(yield* inTree({ "out/app.apk": 1 }, findFile(pattern))).toBe("out/app.apk");
      }),
  );

  it.effect("takes a file that Linux dated a few milliseconds before the build", () =>
    Effect.gen(function* () {
      expect(yield* inTree({ "out/app.apk": -0.008 }, findFile("out/app.apk"))).toBe("out/app.apk");
      expect(yield* inTree({ "out/app.apk": -0.02 }, findFile("out/app.apk"))).toContain(
        "exists but was not written by this build",
      );
    }),
  );
});

describe(findBundleByGlob, () => {
  /** Age the directories too: writing a file touches the one that holds it. */
  const aged = (pattern: string) => (dir: string) => {
    const old = new Date(BUILD_START_MS - 60_000);
    for (const sub of ["dist/My.app/Contents/MacOS", "dist/My.app/Contents", "dist/My.app"]) {
      utimesSync(path.join(dir, sub), old, old);
    }
    return findBundle(pattern)(dir);
  };

  it.effect("returns the outer bundle, not a helper app nested in it", () =>
    Effect.gen(function* () {
      const files = {
        "dist/My.app/Contents/Info.plist": 1,
        "dist/My.app/Contents/Frameworks/Helper.app/Contents/Info.plist": 9,
      };
      expect(yield* inTree(files, findBundle("**/*.app"))).toBe("dist/My.app");
    }),
  );

  it.effect.each(["dist/My.app", "dist/*.app"])("dates a bundle by its contents: %s", (pattern) =>
    Effect.gen(function* () {
      const executable = "dist/My.app/Contents/MacOS/My";
      expect(yield* inTree({ [executable]: 1 }, aged(pattern))).toBe("dist/My.app");
      expect(yield* inTree({ [executable]: -60 }, aged(pattern))).toContain(
        "exists but was not written by this build",
      );
    }),
  );
});

describe(findAndroidArtifact, () => {
  const OUTPUT = "android/app/build/outputs/apk/release";
  const splitElement = (abi: string) => ({
    type: "ONE_OF_MANY",
    filters: [{ filterType: "ABI", value: abi }],
    outputFile: `app-${abi}-release.apk`,
  });
  const universalElement = {
    type: "UNIVERSAL",
    filters: [],
    outputFile: "app-universal-release.apk",
  };

  const findApk = (elements: readonly { readonly outputFile: string }[]) => (dir: string) => {
    writeFileSync(path.join(dir, OUTPUT, "output-metadata.json"), JSON.stringify({ elements }));
    return findAndroidArtifact({
      projectRoot: dir,
      format: "apk",
      buildType: "release",
      minMtimeMs: BUILD_START_MS,
    }).pipe(
      Effect.map(({ path: full, splits }) => ({
        path: path.basename(full),
        splits: splits.map((split) => path.basename(split)),
      })),
    );
  };

  const apks = {
    [`${OUTPUT}/app-universal-release.apk`]: 1,
    [`${OUTPUT}/app-arm64-v8a-release.apk`]: 2,
    [`${OUTPUT}/app-x86_64-release.apk`]: 9,
  };

  it.effect("picks the universal APK over a newer split", () =>
    Effect.gen(function* () {
      const elements = [splitElement("x86_64"), splitElement("arm64-v8a"), universalElement];
      expect(yield* inTree(apks, findApk(elements))).toStrictEqual({
        path: "app-universal-release.apk",
        splits: [],
      });
    }),
  );

  it.effect("reports splits and prefers arm64-v8a when there is no universal APK", () =>
    Effect.gen(function* () {
      const elements = [splitElement("x86_64"), splitElement("arm64-v8a")];
      expect(yield* inTree(apks, findApk(elements))).toStrictEqual({
        path: "app-arm64-v8a-release.apk",
        splits: ["app-x86_64-release.apk", "app-arm64-v8a-release.apk"],
      });
    }),
  );
});
