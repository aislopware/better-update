import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { preparePlatformAssets } from "./update-publish-assets";

const writeExport = (assetContent: string): string => {
  const exportDir = mkdtempSync(path.join(os.tmpdir(), "bu-publish-assets-"));
  writeFileSync(path.join(exportDir, "index.hbc"), "bundle bytes");
  writeFileSync(path.join(exportDir, "notes"), assetContent);
  writeFileSync(
    path.join(exportDir, "metadata.json"),
    JSON.stringify({
      version: 0,
      bundler: "metro",
      fileMetadata: { ios: { bundle: "index.hbc", assets: [{ path: "notes", ext: "txt" }] } },
    }),
  );
  return exportDir;
};

const prepare = (exportDir: string) =>
  preparePlatformAssets({ exportDir, platform: "ios" }).pipe(Effect.provide(NodeFileSystem.layer));

describe(preparePlatformAssets, () => {
  it.effect("hashes the bundle and every asset", () =>
    Effect.gen(function* () {
      const assets = yield* prepare(writeExport("some text"));
      expect(assets.map(({ key, byteSize }) => ({ key, byteSize }))).toStrictEqual([
        { key: "index.hbc", byteSize: 12 },
        { key: "notes", byteSize: 9 },
      ]);
    }),
  );

  it.effect("refuses an empty asset and names it", () =>
    Effect.gen(function* () {
      const exportDir = writeExport("");
      const error = yield* Effect.flip(prepare(exportDir));
      expect(error._tag).toBe("UpdatePublishError");
      expect(error.message).toContain(path.join(exportDir, "notes"));
      expect(error.message).toContain(".txt");
    }),
  );
});
