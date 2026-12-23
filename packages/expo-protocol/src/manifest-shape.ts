import { isCanonicalTimestamp } from "./timestamp";

/**
 * The fields expo-updates reads from a manifest WITHOUT a fallback. On iOS
 * (`ExpoUpdatesUpdate.swift`, `requiredValue` / `.require(...)`) a missing or
 * mistyped one is a native crash on launch that no JS error handler sees, so a
 * manifest is checked against this list before it can be stored and served:
 *
 * - `id`: a UUID string
 * - `createdAt`: a UTC timestamp with milliseconds (see `isCanonicalTimestamp`)
 * - `runtimeVersion`: a string
 * - `launchAsset.url`: a URL string (absolute, or relative to the update URL)
 * - every entry in `assets`: `key`, `url` and `fileExtension` strings
 */

const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

/** Relative asset URLs resolve against the update URL on-device; any origin proves they parse. */
const RESOLUTION_BASE = "https://updates.invalid/manifest/";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isUrlString = (value: unknown): boolean =>
  typeof value === "string" && value.length > 0 && URL.canParse(value, RESOLUTION_BASE);

const assetError = (asset: unknown, path: string): string | undefined => {
  if (!isRecord(asset)) {
    return `${path} must be an object`;
  }
  if (typeof asset["key"] !== "string") {
    return `${path}.key must be a string`;
  }
  if (!isUrlString(asset["url"])) {
    return `${path}.url must be a URL string`;
  }
  return typeof asset["fileExtension"] === "string"
    ? undefined
    : `${path}.fileExtension must be a string`;
};

const assetsError = (assets: unknown): string | undefined => {
  if (assets === undefined) {
    return undefined;
  }
  if (!Array.isArray(assets)) {
    return "manifest.assets must be an array";
  }
  return assets
    .map((asset: unknown, index) => assetError(asset, `manifest.assets[${String(index)}]`))
    .find((error) => error !== undefined);
};

const launchAssetError = (launchAsset: unknown): string | undefined => {
  if (!isRecord(launchAsset)) {
    return "manifest.launchAsset must be an object";
  }
  return isUrlString(launchAsset["url"])
    ? undefined
    : "manifest.launchAsset.url must be a URL string";
};

/**
 * Why `manifest` would crash expo-updates on iOS, or `undefined` when every
 * field the client requires is present and well-typed. Pure.
 */
export const manifestShapeError = (manifest: unknown): string | undefined => {
  if (!isRecord(manifest)) {
    return "manifest must be a JSON object";
  }
  const { id, createdAt, runtimeVersion } = manifest;
  if (typeof id !== "string" || !UUID_PATTERN.test(id)) {
    return "manifest.id must be a UUID";
  }
  if (!isCanonicalTimestamp(createdAt)) {
    return "manifest.createdAt must be a UTC timestamp with milliseconds, such as 2026-01-01T00:00:00.000Z";
  }
  if (typeof runtimeVersion !== "string" || runtimeVersion.length === 0) {
    return "manifest.runtimeVersion must be a non-empty string";
  }
  return launchAssetError(manifest["launchAsset"]) ?? assetsError(manifest["assets"]);
};
