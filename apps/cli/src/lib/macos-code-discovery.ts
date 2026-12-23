/**
 * Discovery half of macOS code signing: find every code item inside an `.app`
 * (nested bundles, loose Mach-O files), tell executables from libraries, and
 * resolve which file is each bundle's main executable — the one its bundle
 * signature covers, so it must not be signed on its own.
 */
import { access, open, readdir, readFile, readlink } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

import { parsePlist } from "./plist";

/** Bundle-shaped directories codesign treats as one nested code unit. */
const NESTED_BUNDLE_EXTENSIONS = [
  ".framework",
  ".app",
  ".xpc",
  ".appex",
  ".systemextension",
  ".dext",
  ".bundle",
  ".plugin",
];

/** Loose files that are always code, regardless of exec bit. */
const CODE_FILE_EXTENSIONS = [".dylib", ".so", ".node"];

const hasExtension = (name: string, extensions: readonly string[]): boolean => {
  const lower = name.toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext));
};

// ── Mach-O header ─────────────────────────────────────────────────

/** `mach_header.filetype` values that matter for signing decisions. */
export type MachOKind = "executable" | "dylib" | "bundle" | "other";

const FILETYPE_KINDS: Readonly<Record<number, MachOKind>> = {
  2: "executable",
  6: "dylib",
  8: "bundle",
};

const HEADER_BYTES = 32;

const kindOf = (filetype: number): MachOKind => FILETYPE_KINDS[filetype] ?? "other";

/** File type of a thin Mach-O header in either byte order; `null` if not thin Mach-O. */
const thinMachOKind = (header: Buffer): MachOKind | null => {
  if (header.length < 16) {
    return null;
  }
  switch (header.toString("hex", 0, 4)) {
    case "cffaedfe":
    case "cefaedfe": {
      return kindOf(header.readUInt32LE(12));
    }
    case "feedfacf":
    case "feedface": {
      return kindOf(header.readUInt32BE(12));
    }
    default: {
      return null;
    }
  }
};

/**
 * Byte offset of a fat (universal) binary's first slice, read from its first
 * `fat_arch` (32-bit offsets) or `fat_arch_64` entry; `undefined` when the
 * header is not a big-endian fat header.
 */
export const fatSliceOffset = (header: Buffer): number | undefined => {
  if (header.length < 24) {
    return undefined;
  }
  switch (header.toString("hex", 0, 4)) {
    case "cafebabe": {
      return header.readUInt32BE(16);
    }
    case "cafebabf": {
      return Number(header.readBigUInt64BE(16));
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Classify a Mach-O: thin binaries directly, fat binaries via their first
 * slice's header (every slice of a universal binary has the same file type).
 * `null` for anything that is not Mach-O, which filters exec-bit shell scripts
 * and data files out of the signing list — signing those churns resources for
 * no gain and can break scripts that self-inspect. Exported for tests.
 */
export const classifyMachO = (header: Buffer, firstSlice: Buffer | undefined): MachOKind | null => {
  if (fatSliceOffset(header) !== undefined) {
    return firstSlice === undefined ? "other" : (thinMachOKind(firstSlice) ?? "other");
  }
  return thinMachOKind(header);
};

const readMachOKind = (filePath: string) =>
  Effect.promise(async () => {
    const handle = await open(filePath, "r");
    try {
      const header = Buffer.alloc(HEADER_BYTES);
      const { bytesRead } = await handle.read(header, 0, HEADER_BYTES, 0);
      const head = header.subarray(0, bytesRead);
      const offset = fatSliceOffset(head);
      if (offset === undefined) {
        return classifyMachO(head, undefined);
      }
      const slice = Buffer.alloc(HEADER_BYTES);
      const sliceRead = await handle.read(slice, 0, HEADER_BYTES, offset);
      return classifyMachO(head, slice.subarray(0, sliceRead.bytesRead));
    } finally {
      await handle.close();
    }
  });

// ── signing order ─────────────────────────────────────────────────

/**
 * Inside-out signing order: deepest paths first so every nested item is sealed
 * before the code that contains it. Ties break lexicographically for
 * determinism. The outer bundle is appended by the caller, never here.
 */
export const orderForSigning = <T extends { readonly path: string }>(
  items: readonly T[],
): readonly T[] =>
  [...items].toSorted((left, right) => {
    const depthLeft = left.path.split(path.sep).length;
    const depthRight = right.path.split(path.sep).length;
    return depthRight === depthLeft ? left.path.localeCompare(right.path) : depthRight - depthLeft;
  });

// ── bundle metadata ───────────────────────────────────────────────

export interface BundleInfo {
  readonly bundleId: string | undefined;
  /** Absolute path of the main executable, when the bundle declares one. */
  readonly mainExecutable: string | undefined;
  /** Where the bundle's embedded provisioning profile is, or would be. */
  readonly profilePath: string;
}

const pathExists = (filePath: string) =>
  Effect.promise(async () => {
    try {
      await access(filePath);
      return true;
    } catch {
      return false;
    }
  });

const readPlistAt = (plistPath: string) =>
  Effect.promise(async () => {
    try {
      return parsePlist(await readFile(plistPath));
    } catch {
      return undefined;
    }
  });

const stringField = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

interface BundleLayout {
  readonly infoPlist: string;
  readonly executableDir: string;
  readonly profileDir: string;
}

const frameworkLayout = (bundlePath: string) =>
  Effect.promise(async (): Promise<BundleLayout> => {
    const current = await readlink(path.join(bundlePath, "Versions", "Current")).catch(
      () => undefined,
    );
    const versionDir =
      current === undefined ? bundlePath : path.join(bundlePath, "Versions", current);
    return {
      infoPlist: path.join(versionDir, "Resources", "Info.plist"),
      executableDir: versionDir,
      profileDir: versionDir,
    };
  });

const contentsLayout = (bundlePath: string): BundleLayout => ({
  infoPlist: path.join(bundlePath, "Contents", "Info.plist"),
  executableDir: path.join(bundlePath, "Contents", "MacOS"),
  profileDir: path.join(bundlePath, "Contents"),
});

/** Everything at the bundle root: a DriverKit driver, or a resource bundle `swift build` wrote. */
const flatLayouts = (bundlePath: string): readonly BundleLayout[] =>
  [path.join(bundlePath, "Info.plist"), path.join(bundlePath, "Resources", "Info.plist")].map(
    (infoPlist) => ({ infoPlist, executableDir: bundlePath, profileDir: bundlePath }),
  );

/** Bundle kinds codesign also accepts without a `Contents` directory. */
const FLAT_BUNDLE_EXTENSIONS = [".bundle", ".plugin", ".dext"];

/** The layout whose Info.plist exists, or undefined for a directory without one. */
const findLayout = (bundlePath: string) =>
  Effect.gen(function* () {
    const layouts = hasExtension(bundlePath, [".framework"])
      ? [yield* frameworkLayout(bundlePath)]
      : [
          contentsLayout(bundlePath),
          ...(hasExtension(bundlePath, FLAT_BUNDLE_EXTENSIONS) ? flatLayouts(bundlePath) : []),
        ];
    for (const layout of layouts) {
      if (yield* pathExists(layout.infoPlist)) {
        return layout;
      }
    }
    return undefined;
  });

/**
 * Read a bundle's identifier and main executable. Frameworks keep both under
 * `Versions/<current>/` (`Resources/Info.plist`, binary at the version root),
 * drivers and flat resource bundles at the bundle root, and every other kind
 * uses the `Contents/` layout. The returned executable path is built from the
 * literal `Versions/<current>` directory — never a realpath — so it compares
 * equal to what {@link collectNestedCode} reports.
 */
export const readBundleInfo = (bundlePath: string) =>
  Effect.gen(function* () {
    const layout = (yield* findLayout(bundlePath)) ?? contentsLayout(bundlePath);
    const info = yield* readPlistAt(layout.infoPlist);
    const executable = stringField(info?.["CFBundleExecutable"]);
    return {
      bundleId: stringField(info?.["CFBundleIdentifier"]),
      mainExecutable:
        executable === undefined ? undefined : path.join(layout.executableDir, executable),
      profilePath: path.join(layout.profileDir, "embedded.provisionprofile"),
    } satisfies BundleInfo;
  });

// ── nested code ───────────────────────────────────────────────────

export interface NestedCodeItem {
  readonly path: string;
  /** `bundle` for bundle directories; the Mach-O kind for loose files. */
  readonly kind: "bundle" | MachOKind;
}

/** Bundle kinds that often hold only resources (SwiftPM and CocoaPods write such `.bundle`s). */
const RESOURCE_BUNDLE_EXTENSIONS = [".bundle", ".plugin"];

/**
 * Whether codesign treats the directory as code of its own. A resource bundle
 * without an Info.plist cannot be signed at all, and one under `Resources`
 * without an executable is sealed by its parent like any other resource.
 * Everywhere else (`PlugIns`, `Frameworks`, …) signing the parent requires the
 * bundle to be signed first, executable or not. A broken bundle of any other
 * kind is still reported, so signing it says what is wrong.
 */
const isCodeBundle = (bundlePath: string, inResources: boolean) =>
  Effect.gen(function* () {
    if (!hasExtension(bundlePath, NESTED_BUNDLE_EXTENSIONS)) {
      return false;
    }
    if (!hasExtension(bundlePath, RESOURCE_BUNDLE_EXTENSIONS)) {
      return true;
    }
    if ((yield* findLayout(bundlePath)) === undefined) {
      return false;
    }
    const { mainExecutable } = yield* readBundleInfo(bundlePath);
    return !inResources || (mainExecutable !== undefined && (yield* pathExists(mainExecutable)));
  });

const listEntries = (dirPath: string) =>
  Effect.promise(async () => readdir(dirPath, { withFileTypes: true }));

/** `inResources`: whether `dirPath` is under a `Resources` directory of its nearest code bundle. */
const walkNestedCode = (
  dirPath: string,
  inResources: boolean,
): Effect.Effect<readonly NestedCodeItem[]> =>
  Effect.gen(function* () {
    const entries = yield* listEntries(dirPath);
    const collected = yield* Effect.all(
      entries.map((entry) =>
        Effect.gen(function* () {
          if (entry.isSymbolicLink()) {
            return [] as readonly NestedCodeItem[];
          }
          const entryPath = path.join(dirPath, entry.name);
          if (entry.isDirectory()) {
            // Descend even into bundle dirs: frameworks carry loose dylibs of
            // their own that need individual signatures underneath the
            // framework's.
            const isCode = yield* isCodeBundle(entryPath, inResources);
            const nested = yield* walkNestedCode(
              entryPath,
              !isCode && (inResources || entry.name === "Resources"),
            );
            return isCode ? [{ path: entryPath, kind: "bundle" as const }, ...nested] : nested;
          }
          if (!entry.isFile()) {
            return [];
          }
          const kind = yield* readMachOKind(entryPath);
          if (kind !== null) {
            return [{ path: entryPath, kind }];
          }
          return hasExtension(entry.name, CODE_FILE_EXTENSIONS)
            ? [{ path: entryPath, kind: "dylib" as const }]
            : [];
        }),
      ),
    );
    return collected.flat();
  });

/**
 * Recursively collect nested code inside `dirPath`: bundle directories and
 * loose Mach-O files. Symlinks are never followed (framework `Versions/Current`
 * links would double-visit), and the outer bundle itself is NOT in the result.
 */
export const collectNestedCode = (dirPath: string): Effect.Effect<readonly NestedCodeItem[]> =>
  walkNestedCode(dirPath, false);

/** Reverse-DNS-safe identifier suffix for a loose code file (`-i <id>`). */
export const looseCodeIdentifier = (ownerBundleId: string, filePath: string): string =>
  `${ownerBundleId}.${path.basename(filePath).replaceAll(/[^A-Za-z0-9.-]/gu, "-")}`;
