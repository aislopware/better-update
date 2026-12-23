import { glob } from "node:fs/promises";
import path from "node:path";

import { FileSystem, Effect, Option, Schema } from "effect";
import { maxBy, upperFirst } from "es-toolkit";

import type { PlatformError } from "effect/PlatformError";

import { ArtifactNotFoundError } from "./exit-codes";

export interface FindIosArtifactOptions {
  readonly exportPath: string;
}

export interface FindAndroidArtifactOptions {
  readonly projectRoot: string;
  readonly format: "apk" | "aab";
  readonly flavor?: string;
  readonly buildType: "debug" | "release";
  /** Gradle module that produced the artifact. Default "app" (RN/Expo layout). */
  readonly module?: string;
  /**
   * If provided, only artifacts with mtimeMs >= this value are considered.
   * Used to exclude stale artifacts from previous builds when the current
   * build failed to write an expected output.
   */
  readonly minMtimeMs?: number;
}

interface FoundFile {
  readonly path: string;
  readonly mtimeMs: number;
}

/**
 * Linux stamps a file with the time of the last kernel tick, up to 10 ms ago, so
 * a file written right after `Date.now()` can look older than it.
 */
const CLOCK_TICK_MS = 10;

const isWrittenSince = (file: FoundFile, minMtimeMs: number): boolean =>
  file.mtimeMs >= minMtimeMs - CLOCK_TICK_MS;

/**
 * Case-insensitive filename filter: match by trailing extension, or by the
 * exact file name for outputs whose directory holds same-extension siblings
 * (e.g. R8 writes mapping/seeds/usage/configuration/resources `.txt` files
 * side by side — only `mapping.txt` is the symbolication artifact).
 */
export type FileNameMatcher = { readonly extension: string } | { readonly fileName: string };

const toPredicate = (matcher: FileNameMatcher): ((entryLowerCase: string) => boolean) =>
  "fileName" in matcher
    ? (entryLowerCase) => entryLowerCase === matcher.fileName.toLowerCase()
    : (entryLowerCase) => entryLowerCase.endsWith(matcher.extension.toLowerCase());

const mtimeMsOf = (info: FileSystem.File.Info): number =>
  Option.match(info.mtime, { onNone: () => 0, onSome: (date) => date.getTime() });

const walkAndFind = (
  root: string,
  matches: (entryLowerCase: string) => boolean,
): Effect.Effect<readonly FoundFile[], PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    // No fs.exists pre-check: readDirectory on a missing/non-dir path fails
    // With a PlatformError that we catch into an empty list below.
    const entries = yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []));

    const results: FoundFile[] = [];
    for (const entry of entries) {
      const fullPath = path.join(root, entry);
      const stat = yield* fs.stat(fullPath).pipe(Effect.option);
      if (Option.isSome(stat)) {
        const info = stat.value;
        if (info.type === "Directory") {
          const nested = yield* walkAndFind(fullPath, matches);
          results.push(...nested);
        } else if (info.type === "File" && matches(entry.toLowerCase())) {
          results.push({ path: fullPath, mtimeMs: mtimeMsOf(info) });
        }
      }
    }
    return results;
  });

const newest = (files: readonly FoundFile[], minMtimeMs?: number): FoundFile | undefined => {
  const eligible =
    minMtimeMs === undefined ? files : files.filter((file) => isWrittenSince(file, minMtimeMs));
  return maxBy(eligible, (file) => file.mtimeMs);
};

export const findIosArtifact = ({
  exportPath,
}: FindIosArtifactOptions): Effect.Effect<
  string,
  ArtifactNotFoundError | PlatformError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const files = yield* walkAndFind(exportPath, toPredicate({ extension: ".ipa" }));
    const picked = newest(files);
    if (!picked) {
      return yield* new ArtifactNotFoundError({
        message: `No .ipa file found under "${exportPath}".`,
      });
    }
    return picked.path;
  });

/**
 * Optional variant of the finders above: newest file matching `matcher` under
 * `root`, or `null` when nothing (recent enough) is there. Used for
 * best-effort debug-artifact capture, where a missing output is normal
 * (e.g. no ProGuard mapping when minification is off).
 */
export const findNewestFileUnder = (params: {
  readonly root: string;
  readonly matcher: FileNameMatcher;
  readonly minMtimeMs?: number;
}): Effect.Effect<string | null, PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const files = yield* walkAndFind(params.root, toPredicate(params.matcher));
    const picked = newest(files, params.minMtimeMs);
    return picked ? picked.path : null;
  });

export interface FindArtifactByGlobOptions {
  /** Directory a relative pattern is resolved against. */
  readonly baseDir: string;
  /** A literal path, or a glob like `app/build/**\/*.aab` / `dist/*.{exe,msi}`. */
  readonly pattern: string;
  readonly minMtimeMs?: number;
}

interface FoundEntry extends FoundFile {
  readonly type: FileSystem.File.Type;
}

const statEntry = (
  fullPath: string,
): Effect.Effect<readonly FoundEntry[], never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.stat(fullPath).pipe(
      Effect.map((info) => [{ path: fullPath, type: info.type, mtimeMs: mtimeMsOf(info) }]),
      Effect.orElseSucceed(() => []),
    );
  });

/** Everything on disk that matches the glob. node_modules is skipped unless the pattern names it. */
const globEntries = ({
  baseDir,
  pattern,
}: FindArtifactByGlobOptions): Effect.Effect<
  readonly FoundEntry[],
  ArtifactNotFoundError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const exclude = pattern.includes("node_modules") ? [] : ["**/node_modules/**"];
    const matches = yield* Effect.tryPromise({
      try: async () => Array.fromAsync(glob(pattern, { cwd: baseDir, exclude })),
      catch: (cause) =>
        new ArtifactNotFoundError({
          message: `Invalid artifactPath "${pattern}": ${String(cause)}`,
        }),
    });
    const found = yield* Effect.all(
      matches.map((match) => statEntry(path.resolve(baseDir, match))),
    );
    return found.flat();
  });

const isLiteral = (pattern: string): boolean => !/[*?[{]/u.test(pattern);

const findCandidates = (options: FindArtifactByGlobOptions) =>
  isLiteral(options.pattern)
    ? statEntry(path.resolve(options.baseDir, options.pattern))
    : globEntries(options);

/** The newest candidate, or the error that says why none can be this build's artifact. */
const pickArtifact = (
  candidates: readonly FoundFile[],
  { baseDir, pattern, minMtimeMs }: FindArtifactByGlobOptions,
): Effect.Effect<string, ArtifactNotFoundError> => {
  const picked = newest(candidates, minMtimeMs);
  if (picked) {
    return Effect.succeed(picked.path);
  }
  const stale = newest(candidates);
  if (stale) {
    return Effect.fail(
      new ArtifactNotFoundError({
        message:
          `"${stale.path}" exists but was not written by this build. ` +
          "If the build command copies it with its old timestamp, touch it afterwards.",
      }),
    );
  }
  return Effect.fail(
    new ArtifactNotFoundError({
      message: isLiteral(pattern)
        ? `No artifact found at "${path.resolve(baseDir, pattern)}".`
        : `Nothing under "${baseDir}" matches "${pattern}". Use ** to match nested directories.`,
    }),
  );
};

/**
 * Resolve a custom-command build artifact from a user-supplied path: the newest
 * matching file, written at or after `minMtimeMs`.
 */
export const findArtifactByGlob = (
  options: FindArtifactByGlobOptions,
): Effect.Effect<string, ArtifactNotFoundError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const candidates = yield* findCandidates(options);
    return yield* pickArtifact(
      candidates.filter((entry) => entry.type === "File"),
      options,
    );
  });

/**
 * {@link findArtifactByGlob} for a directory bundle (`dist/mac/*.app`). A bundle is
 * matched whole: one nested in another match (a helper app) is part of it.
 */
export const findBundleByGlob = (
  options: FindArtifactByGlobOptions,
): Effect.Effect<string, ArtifactNotFoundError | PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const candidates = yield* findCandidates(options);
    const directories = candidates.filter((entry) => entry.type === "Directory");
    const bundles = directories.filter(
      (entry) => !directories.some((other) => entry.path.startsWith(`${other.path}${path.sep}`)),
    );
    const dated = yield* Effect.all(
      bundles.map((bundle) =>
        // Rebuilding in place changes files inside, not the bundle directory's own mtime.
        Effect.map(
          walkAndFind(bundle.path, () => true),
          (files) => ({
            path: bundle.path,
            mtimeMs: Math.max(bundle.mtimeMs, newest(files)?.mtimeMs ?? 0),
          }),
        ),
      ),
    );
    return yield* pickArtifact(dated, options);
  });

/**
 * Every file a custom command produced that matches `pattern`, written at or
 * after `minMtimeMs`, sorted by path. A desktop build may ship several
 * installers at once, each its own build.
 */
export const findArtifactsByGlob = (
  options: FindArtifactByGlobOptions,
): Effect.Effect<readonly string[], ArtifactNotFoundError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const { baseDir, pattern, minMtimeMs = 0 } = options;
    const entries = yield* globEntries(options);
    const found = entries
      .filter((entry) => entry.type === "File" && isWrittenSince(entry, minMtimeMs))
      .map((entry) => entry.path)
      .toSorted();
    if (found.length === 0) {
      return yield* new ArtifactNotFoundError({
        message: `No file matching "${pattern}" was written under "${baseDir}" by this build.`,
      });
    }
    return found;
  });

export interface AndroidArtifact {
  readonly path: string;
  /** Every APK when Gradle wrote only per-ABI or per-density ones; `path` is one of them. */
  readonly splits: readonly string[];
}

/** The part of AGP's `output-metadata.json` that tells a split APK from a universal one. */
const ApkOutputMetadata = Schema.fromJsonString(
  Schema.Struct({
    elements: Schema.Array(
      Schema.Struct({
        outputFile: Schema.String,
        filters: Schema.Array(Schema.Struct({ filterType: Schema.String, value: Schema.String })),
      }),
    ),
  }),
);

/**
 * With `splits` enabled Gradle packages several APKs in one task, so the newest is
 * an arbitrary one. The metadata beside them names the APK without filters, which
 * runs on every device. Without readable metadata the newest is the best guess.
 */
const selectApk = (
  newestApk: FoundFile,
  eligible: readonly FoundFile[],
): Effect.Effect<AndroidArtifact, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = path.dirname(newestApk.path);
    const elements = yield* fs.readFileString(path.join(dir, "output-metadata.json")).pipe(
      Effect.flatMap(Schema.decodeEffect(ApkOutputMetadata)),
      Effect.map((metadata) => metadata.elements),
      Effect.orElseSucceed(() => []),
    );
    const apks = elements
      .map((element) => ({ path: path.join(dir, element.outputFile), filters: element.filters }))
      .filter((apk) => eligible.some((file) => file.path === apk.path));
    const universal = apks.find((apk) => apk.filters.length === 0);
    const [firstSplit] = apks;
    if (universal !== undefined || firstSplit === undefined) {
      return { path: universal?.path ?? newestApk.path, splits: [] };
    }
    const arm64 = apks.find((apk) => apk.filters.some((filter) => filter.value === "arm64-v8a"));
    return { path: (arm64 ?? firstSplit).path, splits: apks.map((apk) => apk.path) };
  });

/** Newest `.${format}` under the variant's output directory, else anywhere under `outputs`. */
export const findAndroidArtifact = ({
  projectRoot,
  format,
  flavor,
  buildType,
  minMtimeMs,
  module: gradleModule = "app",
}: FindAndroidArtifactOptions): Effect.Effect<
  AndroidArtifact,
  ArtifactNotFoundError | PlatformError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const outputsRoot = path.join(projectRoot, "android", gradleModule, "build", "outputs");
    // Bundles go to `bundle/<flavor><BuildType>`, APKs to `apk/<flavor>/<buildType>`.
    const expectedDir =
      format === "aab"
        ? path.join(outputsRoot, "bundle", flavor ? `${flavor}${upperFirst(buildType)}` : buildType)
        : path.join(outputsRoot, "apk", ...(flavor ? [flavor] : []), buildType);

    for (const root of [expectedDir, outputsRoot]) {
      const files = yield* walkAndFind(root, toPredicate({ extension: `.${format}` }));
      const eligible = files.filter((file) => isWrittenSince(file, minMtimeMs ?? 0));
      const picked = newest(eligible);
      if (picked) {
        return format === "apk"
          ? yield* selectApk(picked, eligible)
          : { path: picked.path, splits: [] };
      }
    }
    return yield* new ArtifactNotFoundError({
      message: `No .${format} artifact found under "${outputsRoot}"${minMtimeMs === undefined ? "" : " (newer than build start)"}.`,
    });
  });
