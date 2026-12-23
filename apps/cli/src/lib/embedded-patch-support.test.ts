import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import {
  embeddedPatchSupport,
  embeddedPatchWarning,
  readCopiesEmbeddedAssets,
  readExpoUpdatesVersion,
} from "./embedded-patch-support";

describe(embeddedPatchSupport, () => {
  it.each([
    ["54.0.9", "no-patches"],
    ["55.0.30", "needs-copy-flag"],
    ["55.0.31", "supported"],
    ["56.0.26", "needs-copy-flag"],
    ["56.0.27", "supported"],
    ["57.0.22", "needs-copy-flag"],
    ["57.0.23", "supported"],
    ["57.1.0", "supported"],
    ["58.0.0", "needs-copy-flag"],
    ["58.0.0-canary-20260909-ea7a89a", "needs-copy-flag"],
    ["58.0.1", "supported"],
    ["57.0.23-rc.0", "needs-copy-flag"],
    ["57.0.24-rc.0", "supported"],
    ["59.0.0-canary-20261127", "supported"],
  ])("%s → %s", (version, expected) => {
    expect(embeddedPatchSupport(version)).toBe(expected);
  });
});

describe(embeddedPatchWarning, () => {
  it("stays quiet when the installed expo-updates patches against the binary", () => {
    expect(
      embeddedPatchWarning({ version: "57.0.23", copiesEmbeddedAssets: false }),
    ).toBeUndefined();
  });

  it("stays quiet when the binary copies its embedded assets", () => {
    expect(
      embeddedPatchWarning({ version: "57.0.10", copiesEmbeddedAssets: true }),
    ).toBeUndefined();
  });

  it("names the flag and the fixed releases for an older expo-updates", () => {
    const warning = embeddedPatchWarning({ version: "57.0.10", copiesEmbeddedAssets: false });
    expect(warning).toContain("expo-updates 57.0.10");
    expect(warning).toContain("EX_UPDATES_COPY_EMBEDDED_ASSETS");
    expect(warning).toContain("57.0.23");
    expect(warning).toContain("full bundle");
  });

  it("warns when expo-updates is not found", () => {
    expect(embeddedPatchWarning({ version: undefined, copiesEmbeddedAssets: false })).toContain(
      "Could not find expo-updates",
    );
  });
});

describe("project probes", () => {
  const roots: string[] = [];
  const makeRoot = () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "embedded-patch-")));
    roots.push(root);
    return root;
  };
  const write = (root: string, relative: string, content: string) => {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  };

  afterEach(() => {
    roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
  });

  it.effect("reads expo-updates hoisted to a workspace root", () =>
    Effect.gen(function* () {
      const root = makeRoot();
      write(root, "node_modules/expo-updates/package.json", '{"version":"56.0.20"}');
      mkdirSync(path.join(root, "apps", "mobile"), { recursive: true });
      expect(yield* readExpoUpdatesVersion(path.join(root, "apps", "mobile"))).toBe("56.0.20");
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("reads the copy flag the way each platform's build does", () =>
    Effect.gen(function* () {
      const root = makeRoot();
      write(root, "ios/Podfile.properties.json", '{"updatesCopyEmbeddedAssets":"false"}');
      write(
        root,
        "android/gradle.properties",
        "EX_UPDATES_COPY_EMBEDDED_ASSETS=false\norg.gradle.jvmargs=-Xmx2g\nEX_UPDATES_COPY_EMBEDDED_ASSETS=true\n",
      );
      const read = (platform: "ios" | "android", envValue?: string) =>
        readCopiesEmbeddedAssets({ projectRoot: root, platform, envValue });
      // iOS: the env var counts only as exactly "1".
      expect(yield* read("ios")).toBe(false);
      expect(yield* read("ios", "true")).toBe(false);
      expect(yield* read("ios", "1")).toBe(true);
      // Android: the last gradle.properties entry, overridden either way by the env var.
      expect(yield* read("android")).toBe(true);
      expect(yield* read("android", "0")).toBe(false);
      expect(yield* read("android", "Y")).toBe(true);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("reads updatesCopyEmbeddedAssets from Podfile.properties.json", () =>
    Effect.gen(function* () {
      const root = makeRoot();
      write(root, "ios/Podfile.properties.json", '{"updatesCopyEmbeddedAssets":"true"}');
      expect(
        yield* readCopiesEmbeddedAssets({
          projectRoot: root,
          platform: "ios",
          envValue: undefined,
        }),
      ).toBe(true);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("treats a project without native folders as not copying", () =>
    Effect.gen(function* () {
      const root = makeRoot();
      expect(
        yield* readCopiesEmbeddedAssets({
          projectRoot: root,
          platform: "ios",
          envValue: undefined,
        }),
      ).toBe(false);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
