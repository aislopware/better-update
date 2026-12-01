import { buildManifest } from "./index";
import { manifestShapeError } from "./manifest-shape";

const update = {
  id: "0b7e6a1c-4b8d-4c1e-9f2a-3d5e7f9a1b2c",
  createdAt: "2026-01-01T00:00:00.000Z",
  runtimeVersion: "1.0.0",
  metadata: {},
  extra: undefined,
};
const asset = (key: string, isLaunch: boolean) => ({
  key,
  hash: `hash-${key}`,
  contentChecksum: `sum-${key}`,
  contentType: isLaunch ? "application/javascript" : "image/png",
  fileExt: isLaunch ? "bundle" : "png",
  isLaunch,
});
const rendered = () =>
  buildManifest({
    update,
    assets: [asset("bundle", true), asset("logo", false)],
    assetBaseUrl: "https://assets.example.com",
    serverBaseUrl: "https://updates.example.com",
    projectId: "proj-1",
  }) as Record<string, unknown>;

describe(manifestShapeError, () => {
  it("accepts what buildManifest renders, the shape every served manifest takes", () => {
    expect(manifestShapeError(rendered())).toBeUndefined();
    expect(manifestShapeError({ ...rendered(), assets: undefined })).toBeUndefined();
  });

  it("accepts relative asset URLs, which the client resolves against the update URL", () => {
    expect(
      manifestShapeError({ ...rendered(), launchAsset: { key: "bundle", url: "bundle/abc" } }),
    ).toBeUndefined();
  });

  it.each([
    ["a non-object", "nope", "manifest must be a JSON object"],
    ["a missing id", { id: undefined }, "manifest.id must be a UUID"],
    ["a non-UUID id", { id: "update-1" }, "manifest.id must be a UUID"],
    ["a missing createdAt", { createdAt: undefined }, "manifest.createdAt must be a date string"],
    [
      "an unparsable createdAt",
      { createdAt: "yesterday" },
      "manifest.createdAt must be a date string",
    ],
    [
      "an empty runtimeVersion",
      { runtimeVersion: "" },
      "manifest.runtimeVersion must be a non-empty string",
    ],
    ["no launchAsset", { launchAsset: undefined }, "manifest.launchAsset must be an object"],
    [
      "a launchAsset without url",
      { launchAsset: { key: "bundle" } },
      "manifest.launchAsset.url must be a URL string",
    ],
    ["assets that are not a list", { assets: {} }, "manifest.assets must be an array"],
  ])("rejects %s", (_label, patch, message) => {
    const manifest = typeof patch === "string" ? patch : { ...rendered(), ...patch };
    expect(manifestShapeError(manifest)).toBe(message);
  });

  it.each([
    ["key", "manifest.assets[1].key must be a string"],
    ["url", "manifest.assets[1].url must be a URL string"],
    ["fileExtension", "manifest.assets[1].fileExtension must be a string"],
  ])("names the asset missing its %s", (field, message) => {
    const [first] = rendered()["assets"] as Record<string, unknown>[];
    const broken = { ...first, [field]: undefined };
    expect(manifestShapeError({ ...rendered(), assets: [first, broken] })).toBe(message);
  });
});
