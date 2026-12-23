import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import {
  classifyMachO,
  collectNestedCode,
  looseCodeIdentifier,
  orderForSigning,
  readBundleInfo,
} from "./macos-code-discovery";
import { buildPlistXml } from "./plist";

/** 64-bit little-endian thin header with the given `filetype`. */
const thinHeader = (filetype: number): Buffer => {
  const header = Buffer.alloc(32);
  header.write("cffaedfe", 0, "hex");
  header.writeUInt32LE(filetype, 12);
  return header;
};

/** Big-endian fat header whose first slice starts at `offset`. */
const fatHeader = (offset: number): Buffer => {
  const header = Buffer.alloc(32);
  header.write("cafebabe", 0, "hex");
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(offset, 16);
  return header;
};

describe(classifyMachO, () => {
  it("classifies thin executables, dylibs, and bundles", () => {
    expect(classifyMachO(thinHeader(2), undefined)).toBe("executable");
    expect(classifyMachO(thinHeader(6), undefined)).toBe("dylib");
    expect(classifyMachO(thinHeader(8), undefined)).toBe("bundle");
  });

  it("classifies a universal binary by its first slice", () => {
    expect(classifyMachO(fatHeader(16_384), thinHeader(2))).toBe("executable");
  });

  it("still counts a fat binary whose slice cannot be read as code", () => {
    expect(classifyMachO(fatHeader(16_384), undefined)).toBe("other");
  });

  it("rejects scripts and truncated files", () => {
    expect(classifyMachO(Buffer.from("#!/bin/sh\nexit 0\n"), undefined)).toBeNull();
    expect(classifyMachO(Buffer.from("cffaedfe", "hex"), undefined)).toBeNull();
  });
});

describe(orderForSigning, () => {
  it("sorts deepest paths first, ties lexicographically", () => {
    const ordered = orderForSigning([
      { path: "/a/App.app/Contents/Frameworks/B.framework" },
      { path: "/a/App.app/Contents/Frameworks/B.framework/Versions/A/Libraries/lib.dylib" },
      { path: "/a/App.app/Contents/Frameworks/A.framework" },
    ]);
    expect(ordered.map((item) => item.path)).toStrictEqual([
      "/a/App.app/Contents/Frameworks/B.framework/Versions/A/Libraries/lib.dylib",
      "/a/App.app/Contents/Frameworks/A.framework",
      "/a/App.app/Contents/Frameworks/B.framework",
    ]);
  });
});

describe(looseCodeIdentifier, () => {
  it("prefixes the owner bundle id and sanitizes the file name", () => {
    expect(looseCodeIdentifier("com.example.app", "/x/My.app/Contents/MacOS/my_engine")).toBe(
      "com.example.app.my-engine",
    );
  });
});

/**
 * A Tauri-shaped app: main executable + sidecar side by side in
 * `Contents/MacOS`, a versioned framework with a loose dylib, an XPC service,
 * and a shell script that must not be treated as code.
 */
const makeFixtureApp = (root: string) =>
  Effect.promise(async () => {
    const app = path.join(root, "My.app");
    const macos = path.join(app, "Contents", "MacOS");
    const framework = path.join(app, "Contents", "Frameworks", "Kit.framework");
    const versionA = path.join(framework, "Versions", "A");
    const xpc = path.join(app, "Contents", "XPCServices", "Helper.xpc");
    await mkdir(macos, { recursive: true });
    await mkdir(path.join(versionA, "Resources"), { recursive: true });
    await mkdir(path.join(versionA, "Libraries"), { recursive: true });
    await mkdir(path.join(xpc, "Contents", "MacOS"), { recursive: true });
    await writeFile(
      path.join(app, "Contents", "Info.plist"),
      buildPlistXml({ CFBundleIdentifier: "com.example.app", CFBundleExecutable: "My" }),
    );
    await writeFile(path.join(macos, "My"), thinHeader(2));
    await writeFile(path.join(macos, "engine"), fatHeader(32));
    await writeFile(path.join(macos, "launch.sh"), "#!/bin/sh\nexit 0\n");
    await writeFile(
      path.join(versionA, "Resources", "Info.plist"),
      buildPlistXml({ CFBundleIdentifier: "com.example.kit", CFBundleExecutable: "Kit" }),
    );
    await writeFile(path.join(versionA, "Kit"), thinHeader(6));
    await writeFile(path.join(versionA, "Libraries", "libextra.dylib"), thinHeader(6));
    await symlink("A", path.join(framework, "Versions", "Current"));
    await symlink("Versions/Current/Kit", path.join(framework, "Kit"));
    await writeFile(
      path.join(xpc, "Contents", "Info.plist"),
      buildPlistXml({ CFBundleIdentifier: "com.example.app.helper", CFBundleExecutable: "Helper" }),
    );
    await writeFile(path.join(xpc, "Contents", "MacOS", "Helper"), thinHeader(2));
    return { app, macos, framework, versionA, xpc };
  });

const withTempDir = <Value, Failure>(use: (root: string) => Effect.Effect<Value, Failure>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => mkdtemp(path.join(tmpdir(), "macos-discovery-test-"))),
    use,
    (root) => Effect.promise(async () => rm(root, { recursive: true, force: true })),
  );

describe(collectNestedCode, () => {
  it.effect("finds bundles and Mach-O files with their kinds; skips scripts and symlinks", () =>
    withTempDir((root) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixtureApp(root);
        const found = yield* collectNestedCode(fixture.app);
        // The universal sidecar's slice header is unreadable here (only the fat
        // header was written), so it is code of kind "other".
        const byPath = (left: { readonly path: string }, right: { readonly path: string }) =>
          left.path.localeCompare(right.path);
        expect([...found].toSorted(byPath)).toStrictEqual(
          [
            { path: fixture.framework, kind: "bundle" },
            { path: path.join(fixture.versionA, "Kit"), kind: "dylib" },
            { path: path.join(fixture.versionA, "Libraries", "libextra.dylib"), kind: "dylib" },
            { path: path.join(fixture.macos, "My"), kind: "executable" },
            { path: path.join(fixture.macos, "engine"), kind: "other" },
            { path: fixture.xpc, kind: "bundle" },
            { path: path.join(fixture.xpc, "Contents", "MacOS", "Helper"), kind: "executable" },
          ].toSorted(byPath),
        );
      }),
    ),
  );
});

/** Write files under `root`, by their path relative to it. */
const writeTree = (root: string, files: Readonly<Record<string, Buffer | string>>) =>
  Effect.promise(async () => {
    await Promise.all(
      Object.entries(files).map(async ([relative, content]) => {
        const file = path.join(root, relative);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, content);
      }),
    );
  });

const infoPlist = (name: string, executable?: string) =>
  buildPlistXml({
    CFBundleIdentifier: `com.example.${name}`,
    ...(executable === undefined ? {} : { CFBundleExecutable: executable }),
  });

/** Paths of the nested code in `root`, relative to it, with their kinds. */
const nestedIn = (root: string, files: Readonly<Record<string, Buffer | string>>) =>
  Effect.gen(function* () {
    yield* writeTree(root, files);
    const found = yield* collectNestedCode(root);
    return Object.fromEntries(found.map((item) => [path.relative(root, item.path), item.kind]));
  });

describe("resource bundles", () => {
  it.effect("skips bundles without an Info.plist, which codesign cannot sign", () =>
    withTempDir((root) =>
      Effect.gen(function* () {
        const found = yield* nestedIn(root, {
          "Contents/Resources/Flat_Flat.bundle/data.json": "{}",
          "Contents/Resources/Deep.bundle/Contents/Resources/data.json": "{}",
          "Contents/PlugIns/Loose.plugin/data.json": "{}",
          // Loose code inside one still needs its own signature.
          "Contents/Resources/Flat_Flat.bundle/libextra.dylib": thinHeader(6),
        });
        expect(found).toStrictEqual({
          "Contents/Resources/Flat_Flat.bundle/libextra.dylib": "dylib",
        });
      }),
    ),
  );

  it.effect("leaves a bundle without code under Resources to its parent's seal", () =>
    withTempDir((root) =>
      Effect.gen(function* () {
        const found = yield* nestedIn(root, {
          "Contents/Resources/Deep.bundle/Contents/Info.plist": infoPlist("deep"),
          "Contents/Resources/Flat.bundle/Info.plist": infoPlist("flat"),
          "Contents/Resources/Named.bundle/Contents/Info.plist": infoPlist("named", "Missing"),
          "Contents/Resources/Named.bundle/Inner.bundle/Info.plist": infoPlist("inner"),
        });
        expect(found).toStrictEqual({});
      }),
    ),
  );

  it.effect("keeps a bundle with an executable wherever it is", () =>
    withTempDir((root) =>
      Effect.gen(function* () {
        const found = yield* nestedIn(root, {
          "Contents/Resources/Code.bundle/Contents/Info.plist": infoPlist("code", "Code"),
          "Contents/Resources/Code.bundle/Contents/MacOS/Code": thinHeader(8),
          "Contents/Resources/Flat.plugin/Info.plist": infoPlist("flat", "Flat"),
          "Contents/Resources/Flat.plugin/Flat": thinHeader(8),
        });
        expect(found).toStrictEqual({
          "Contents/Resources/Code.bundle": "bundle",
          "Contents/Resources/Code.bundle/Contents/MacOS/Code": "bundle",
          "Contents/Resources/Flat.plugin": "bundle",
          "Contents/Resources/Flat.plugin/Flat": "bundle",
        });
        expect(
          yield* readBundleInfo(path.join(root, "Contents/Resources/Flat.plugin")),
        ).toMatchObject({ mainExecutable: path.join(root, "Contents/Resources/Flat.plugin/Flat") });
      }),
    ),
  );

  it.effect("keeps one with only an Info.plist outside Resources, where codesign requires it", () =>
    withTempDir((root) =>
      Effect.gen(function* () {
        const found = yield* nestedIn(root, {
          "Contents/PlugIns/Data.bundle/Contents/Info.plist": infoPlist("data"),
          // The app in Resources is code of its own, so its PlugIns count again.
          "Contents/Resources/Helper.app/Contents/Info.plist": infoPlist("helper", "Helper"),
          "Contents/Resources/Helper.app/Contents/PlugIns/Data.bundle/Info.plist":
            infoPlist("more"),
        });
        expect(found).toStrictEqual({
          "Contents/PlugIns/Data.bundle": "bundle",
          "Contents/Resources/Helper.app": "bundle",
          "Contents/Resources/Helper.app/Contents/PlugIns/Data.bundle": "bundle",
        });
      }),
    ),
  );
});

describe("system extensions and drivers", () => {
  it.effect("are bundles whose main executable is not loose code", () =>
    withTempDir((root) =>
      Effect.gen(function* () {
        const extension = "Contents/Library/SystemExtensions/com.example.ext.systemextension";
        const driver = "Contents/Library/SystemExtensions/com.example.driver.dext";
        const found = yield* nestedIn(root, {
          [`${extension}/Contents/Info.plist`]: infoPlist("ext", "com.example.ext"),
          [`${extension}/Contents/MacOS/com.example.ext`]: thinHeader(2),
          [`${driver}/Info.plist`]: infoPlist("driver", "com.example.driver"),
          [`${driver}/com.example.driver`]: thinHeader(2),
        });
        expect(found).toMatchObject({ [extension]: "bundle", [driver]: "bundle" });
        expect(yield* readBundleInfo(path.join(root, extension))).toStrictEqual({
          bundleId: "com.example.ext",
          mainExecutable: path.join(root, extension, "Contents/MacOS/com.example.ext"),
          profilePath: path.join(root, extension, "Contents/embedded.provisionprofile"),
        });
        expect(yield* readBundleInfo(path.join(root, driver))).toStrictEqual({
          bundleId: "com.example.driver",
          mainExecutable: path.join(root, driver, "com.example.driver"),
          profilePath: path.join(root, driver, "embedded.provisionprofile"),
        });
      }),
    ),
  );
});

describe(readBundleInfo, () => {
  it.effect("resolves app, XPC, and versioned-framework main executables", () =>
    withTempDir((root) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixtureApp(root);
        expect(yield* readBundleInfo(fixture.app)).toStrictEqual({
          bundleId: "com.example.app",
          mainExecutable: path.join(fixture.macos, "My"),
          profilePath: path.join(fixture.app, "Contents", "embedded.provisionprofile"),
        });
        expect(yield* readBundleInfo(fixture.xpc)).toStrictEqual({
          bundleId: "com.example.app.helper",
          mainExecutable: path.join(fixture.xpc, "Contents", "MacOS", "Helper"),
          profilePath: path.join(fixture.xpc, "Contents", "embedded.provisionprofile"),
        });
        // Built from the literal Versions/A path so it matches discovery output.
        expect(yield* readBundleInfo(fixture.framework)).toMatchObject({
          bundleId: "com.example.kit",
          mainExecutable: path.join(fixture.versionA, "Kit"),
        });
      }),
    ),
  );

  it.effect("reports nothing for a bundle without an Info.plist", () =>
    withTempDir((root) =>
      Effect.gen(function* () {
        const bare = path.join(root, "Bare.app");
        yield* Effect.promise(async () => mkdir(bare));
        expect(yield* readBundleInfo(bare)).toMatchObject({
          bundleId: undefined,
          mainExecutable: undefined,
        });
      }),
    ),
  );
});
