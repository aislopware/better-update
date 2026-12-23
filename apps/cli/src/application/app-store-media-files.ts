/**
 * The local side of App Store **store media**: find the images of a directory or of
 * a `<locale>/<device>/*.png` tree, and check them before anything is uploaded.
 */
import path from "node:path";

import { Effect, FileSystem } from "effect";

import type AppleUtils from "@expo/apple-utils";

import { resolveScreenshotDisplayType } from "../lib/asc-display-types";
import { InvalidArgumentError } from "../lib/exit-codes";

/** Image extensions App Store screenshots accept. */
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

/** Collect the image files in a directory, sorted by name (the upload order). */
export const collectImages = (dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const entries = yield* fs.readDirectory(dir).pipe(
      Effect.mapError(
        (cause) =>
          new InvalidArgumentError({
            message: `Could not read directory "${dir}": ${String(cause)}`,
          }),
      ),
    );
    // Numeric-aware sort so `2.png` precedes `10.png` (upload order == on-store
    // order, since uploadScreenshot omits `position`). Plain lexicographic order
    // would publish 1, 10, 11, 2, … out of sequence.
    const imageNames = [...entries]
      .filter((name) => IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase()))
      .toSorted((left, right) => left.localeCompare(right, "en", { numeric: true }));
    const images: string[] = [];
    for (const name of imageNames) {
      const full = path.join(dir, name);
      const info = yield* fs.stat(full).pipe(Effect.orElseSucceed(() => null));
      // Keep image-extension entries whose stat fails (broken symlink / perms /
      // race) for `requireReadableFiles` to report instead of silently dropping
      // them; only skip entries confirmed to be a non-file (e.g. a dir "x.png").
      if (info === null || info.type === "File") {
        images.push(full);
      }
    }
    return images;
  });

/**
 * Fail unless every path is a readable, non-empty file. apple-utils opens a file
 * only when it uploads it, which is after the screenshots it replaces are deleted,
 * so run this before the first change on App Store Connect.
 */
export const requireReadableFiles = (filePaths: readonly string[]) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const readable = yield* Effect.forEach(
      filePaths,
      (filePath) =>
        fs.access(filePath, { readable: true }).pipe(
          Effect.andThen(fs.stat(filePath)),
          Effect.map((info) => info.type === "File" && info.size > 0),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 8 },
    );
    const bad = filePaths.filter((_, index) => readable[index] !== true);
    if (bad.length > 0) {
      return yield* new InvalidArgumentError({
        message: `Nothing was changed on App Store Connect. Not a readable, non-empty file: ${bad.join(", ")}`,
      });
    }
    return undefined;
  });

interface LocalDeviceSet {
  readonly displayType: AppleUtils.ScreenshotDisplayType;
  readonly files: readonly string[];
}

export interface LocalLocale {
  readonly locale: string;
  readonly devices: readonly LocalDeviceSet[];
}

/** List the immediate sub-directory names of `dir`, sorted; readability errors surface clearly. */
const listSubdirectories = (dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const entries = yield* fs.readDirectory(dir).pipe(
      Effect.mapError(
        (cause) =>
          new InvalidArgumentError({
            message: `Could not read directory "${dir}": ${String(cause)}`,
          }),
      ),
    );
    const subdirs: string[] = [];
    for (const name of [...entries].toSorted()) {
      const info = yield* fs.stat(path.join(dir, name)).pipe(Effect.orElseSucceed(() => null));
      if (info?.type === "Directory") {
        subdirs.push(name);
      }
    }
    return subdirs;
  });

/** Walk a `<root>/<locale>/<device>/*.png` tree into the per-locale device sets it declares. */
export const walkLocalTree = (rootDir: string) =>
  Effect.gen(function* () {
    const localeNames = yield* listSubdirectories(rootDir);
    const locales: LocalLocale[] = [];
    for (const localeName of localeNames) {
      const localeDir = path.join(rootDir, localeName);
      const deviceNames = yield* listSubdirectories(localeDir);
      const devices: LocalDeviceSet[] = [];
      const seenTypes = new Set<AppleUtils.ScreenshotDisplayType>();
      for (const deviceName of deviceNames) {
        const displayType = yield* resolveScreenshotDisplayType(deviceName);
        // Two directories that resolve to the same device (e.g. `iphone-67` and
        // `APP_IPHONE_67`) would both target one remote set — reject the ambiguity
        // rather than delete + double-upload into it.
        if (seenTypes.has(displayType)) {
          return yield* new InvalidArgumentError({
            message: `Locale "${localeName}" has two directories that map to the same device "${displayType}". Keep only one.`,
          });
        }
        seenTypes.add(displayType);
        const files = yield* collectImages(path.join(localeDir, deviceName));
        if (files.length > 0) {
          devices.push({ displayType, files });
        }
      }
      if (devices.length > 0) {
        locales.push({ locale: localeName, devices });
      }
    }
    if (locales.length === 0) {
      return yield* new InvalidArgumentError({
        message: `No "<locale>/<device>/*.png" screenshots found under "${rootDir}".`,
      });
    }
    return locales;
  });
