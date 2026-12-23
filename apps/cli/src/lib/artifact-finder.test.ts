import { it } from "@effect/vitest";
import { ByteSize, FileSystem, Effect, Exit, Option } from "effect";

import { findAndroidArtifact, findIosArtifact, findNewestFileUnder } from "./artifact-finder";
import { ArtifactNotFoundError } from "./exit-codes";
import { failureError } from "./test-utils";

// ── fake FS ───────────────────────────────────────────────────────

interface FakeFile {
  readonly type: "File";
  readonly mtimeMs: number;
}
interface FakeDir {
  readonly type: "Directory";
}
type FakeEntry = FakeFile | FakeDir;

const mkInfo = (entry: FakeEntry): FileSystem.File.Info => ({
  type: entry.type,
  mtime: entry.type === "File" ? Option.some(new Date(entry.mtimeMs)) : Option.none(),
  atime: Option.none(),
  birthtime: Option.none(),
  dev: 0n,
  ino: Option.none(),
  mode: 0o644,
  nlink: Option.none(),
  uid: Option.none(),
  gid: Option.none(),
  rdev: Option.none(),
  size: ByteSize.zero,
  blksize: Option.none(),
  blocks: Option.none(),
});

const makeFakeFs = (entries: Record<string, FakeEntry>) => {
  const paths = new Set(Object.keys(entries));
  return FileSystem.layerNoop({
    exists: (targetPath: string) => Effect.succeed(paths.has(targetPath)),
    readDirectory: (targetPath: string) =>
      Effect.sync(() => {
        const prefix = `${targetPath}/`;
        const children = new Set<string>();
        for (const full of paths) {
          if (full.startsWith(prefix)) {
            const rest = full.slice(prefix.length);
            const [head] = rest.split("/");
            if (head) {
              children.add(head);
            }
          }
        }
        return [...children];
      }),
    stat: (targetPath: string) => {
      const entry = entries[targetPath];
      if (!entry) {
        return Effect.die(new Error(`ENOENT: ${targetPath}`));
      }
      return Effect.succeed(mkInfo(entry));
    },
  });
};

// ── iOS tests ─────────────────────────────────────────────────────

describe(findIosArtifact, () => {
  it.effect("returns the newest .ipa under exportPath", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/export": { type: "Directory" },
        "/export/OldBuild.ipa": { type: "File", mtimeMs: 1000 },
        "/export/NewBuild.ipa": { type: "File", mtimeMs: 5000 },
        "/export/notes.txt": { type: "File", mtimeMs: 6000 },
      });
      const result = yield* findIosArtifact({ exportPath: "/export" }).pipe(Effect.provide(fs));
      expect(result).toBe("/export/NewBuild.ipa");
    }),
  );

  it.effect("fails when no .ipa found", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/export": { type: "Directory" },
        "/export/readme.md": { type: "File", mtimeMs: 1 },
      });
      const exit = yield* findIosArtifact({ exportPath: "/export" }).pipe(
        Effect.provide(fs),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(ArtifactNotFoundError);
      }
    }),
  );

  it.effect("returns nested .ipa via walk", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/export": { type: "Directory" },
        "/export/nested": { type: "Directory" },
        "/export/nested/inner.ipa": { type: "File", mtimeMs: 9000 },
      });
      const result = yield* findIosArtifact({ exportPath: "/export" }).pipe(Effect.provide(fs));
      expect(result).toBe("/export/nested/inner.ipa");
    }),
  );
});

// ── findNewestFileUnder tests ─────────────────────────────────────

describe(findNewestFileUnder, () => {
  it.effect("with a fileName matcher, ignores newer same-extension siblings", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/mapping": { type: "Directory" },
        "/mapping/release": { type: "Directory" },
        "/mapping/release/mapping.txt": { type: "File", mtimeMs: 100 },
        "/mapping/release/resources.txt": { type: "File", mtimeMs: 900 },
        "/mapping/release/foo-mapping.txt": { type: "File", mtimeMs: 950 },
      });
      const result = yield* findNewestFileUnder({
        root: "/mapping",
        matcher: { fileName: "mapping.txt" },
      }).pipe(Effect.provide(fs));
      expect(result).toBe("/mapping/release/mapping.txt");
    }),
  );

  it.effect("with an extension matcher, returns the newest match", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/maps": { type: "Directory" },
        "/maps/old.map": { type: "File", mtimeMs: 100 },
        "/maps/new.map": { type: "File", mtimeMs: 900 },
      });
      const result = yield* findNewestFileUnder({
        root: "/maps",
        matcher: { extension: ".map" },
      }).pipe(Effect.provide(fs));
      expect(result).toBe("/maps/new.map");
    }),
  );

  it.effect("returns null when nothing matches", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/mapping": { type: "Directory" },
        "/mapping/resources.txt": { type: "File", mtimeMs: 900 },
      });
      const result = yield* findNewestFileUnder({
        root: "/mapping",
        matcher: { fileName: "mapping.txt" },
      }).pipe(Effect.provide(fs));
      expect(result).toBeNull();
    }),
  );
});

// ── Android tests ─────────────────────────────────────────────────

describe(findAndroidArtifact, () => {
  it.effect("finds .aab at expected Gradle output path (no flavor)", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/project/android/app/build/outputs": { type: "Directory" },
        "/project/android/app/build/outputs/bundle": { type: "Directory" },
        "/project/android/app/build/outputs/bundle/release": { type: "Directory" },
        "/project/android/app/build/outputs/bundle/release/app.aab": {
          type: "File",
          mtimeMs: 1234,
        },
      });
      const result = yield* findAndroidArtifact({
        projectRoot: "/project",
        format: "aab",
        buildType: "release",
      }).pipe(Effect.provide(fs));
      expect(result.path).toBe("/project/android/app/build/outputs/bundle/release/app.aab");
    }),
  );

  it.effect("finds the variant's own .apk among newer ones of other variants", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/p/android/app/build/outputs/apk": { type: "Directory" },
        "/p/android/app/build/outputs/apk/prod": { type: "Directory" },
        "/p/android/app/build/outputs/apk/prod/release": { type: "Directory" },
        "/p/android/app/build/outputs/apk/prod/release/app-prod-release.apk": {
          type: "File",
          mtimeMs: 100,
        },
        "/p/android/app/build/outputs/apk/free": { type: "Directory" },
        "/p/android/app/build/outputs/apk/free/release": { type: "Directory" },
        "/p/android/app/build/outputs/apk/free/release/app-free-release.apk": {
          type: "File",
          mtimeMs: 200,
        },
        "/p/android/app/build/outputs/apk/androidTest": { type: "Directory" },
        "/p/android/app/build/outputs/apk/androidTest/app-androidTest.apk": {
          type: "File",
          mtimeMs: 300,
        },
      });
      const result = yield* findAndroidArtifact({
        projectRoot: "/p",
        format: "apk",
        flavor: "prod",
        buildType: "release",
      }).pipe(Effect.provide(fs));
      expect(result).toStrictEqual({
        path: "/p/android/app/build/outputs/apk/prod/release/app-prod-release.apk",
        splits: [],
      });
    }),
  );

  it.effect("finds a flavored .aab under <flavor><BuildType>", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/p/android/app/build/outputs/bundle": { type: "Directory" },
        "/p/android/app/build/outputs/bundle/prodRelease": { type: "Directory" },
        "/p/android/app/build/outputs/bundle/prodRelease/app-prod-release.aab": {
          type: "File",
          mtimeMs: 100,
        },
        "/p/android/app/build/outputs/bundle/freeRelease": { type: "Directory" },
        "/p/android/app/build/outputs/bundle/freeRelease/app-free-release.aab": {
          type: "File",
          mtimeMs: 200,
        },
      });
      const result = yield* findAndroidArtifact({
        projectRoot: "/p",
        format: "aab",
        flavor: "prod",
        buildType: "release",
      }).pipe(Effect.provide(fs));
      expect(result.path).toBe(
        "/p/android/app/build/outputs/bundle/prodRelease/app-prod-release.aab",
      );
    }),
  );

  it.effect("falls back to walking outputs tree when expected dir missing", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/p/android/app/build/outputs": { type: "Directory" },
        "/p/android/app/build/outputs/bundle": { type: "Directory" },
        "/p/android/app/build/outputs/bundle/somewhere-else": { type: "Directory" },
        "/p/android/app/build/outputs/bundle/somewhere-else/fallback.aab": {
          type: "File",
          mtimeMs: 500,
        },
      });
      const result = yield* findAndroidArtifact({
        projectRoot: "/p",
        format: "aab",
        buildType: "release",
      }).pipe(Effect.provide(fs));
      expect(result.path).toBe("/p/android/app/build/outputs/bundle/somewhere-else/fallback.aab");
    }),
  );

  it.effect("fails with ArtifactNotFoundError when nothing matches", () =>
    Effect.gen(function* () {
      const fs = makeFakeFs({
        "/p/android/app/build/outputs": { type: "Directory" },
      });
      const exit = yield* findAndroidArtifact({
        projectRoot: "/p",
        format: "aab",
        buildType: "release",
      }).pipe(Effect.provide(fs), Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(ArtifactNotFoundError);
      }
    }),
  );
});
