// Pure bsdiff content-negotiation logic for the Expo OTA bundle route.
//
// bsdiff patches follow RFC 3229 ("Delta encoding in HTTP", Instance Manipulation)
// semantics on the ASSET/BUNDLE download request (NOT the manifest request):
//   - request advertises support via `a-im: bsdiff`
//   - request carries candidate base ids (`expo-current-update-id`,
//     `expo-embedded-update-id`) and the patch target (`expo-requested-update-id`)
//   - response declares a patch body via `im: bsdiff` + `expo-base-update-id`
//
// Verified against expo/expo @ sdk-56 FileDownloader.kt + CHANGELOG (56.0.0 patch
// content negotiation, 56.0.6 runtime-version on asset requests, 56.0.14 bsdiff
// enabled by default) and docs.expo.dev/eas-update/bundle-diffing.
//
// This module is PURE: no I/O, no Effect. Header lookups are case-insensitive
// (HTTP header names are case-insensitive and the Headers API lowercases them),
// and update ids are lowercased to match the lowercased uuids the client sends.

import { PATCH_BASE_FETCH_HEADER, PATCH_BASE_FETCH_PURPOSE } from "@better-update/expo-protocol";

import { toOptional } from "../lib/nullable";

// patchR2Key + isValidPatchKey are PURE and shared with the CLI (which builds
// the same key to upload patches + detect skips). They live in
// @better-update/expo-protocol so server + CLI agree byte-for-byte on the patch
// key shape; re-exported here so existing server imports stay stable.
export { isValidPatchKey, patchR2Key } from "@better-update/expo-protocol";

type Platform = "ios" | "android";

export interface PatchRequest {
  /** Client advertised bsdiff support via `a-im: bsdiff`. */
  readonly supportsBsdiff: boolean;
  /** Currently-launched update on device — the ONLY valid GA patch base. */
  readonly currentUpdateId: string | undefined;
  /**
   * Update embedded in the binary at build time. Parsed for negotiation/`Vary`
   * but NOT a patch base: SDK-56 clients only patch against their current update
   * (see {@link selectPatchCandidates}).
   */
  readonly embeddedUpdateId: string | undefined;
  /** Update being fetched (the patch target). */
  readonly requestedUpdateId: string | undefined;
  /** Runtime version (sent on asset requests since expo-updates 56.0.6). */
  readonly runtimeVersion: string | undefined;
  /** Platform forwarded on asset requests. */
  readonly platform: Platform | undefined;
}

const lowerOrUndefined = (value: string | null): string | undefined => {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed.toLowerCase() : undefined;
};

const parsePlatform = (value: string | null): Platform | undefined => {
  const lowered = lowerOrUndefined(value);
  return lowered === "ios" || lowered === "android" ? lowered : undefined;
};

const supportsBsdiff = (aim: string | null): boolean => {
  if (!aim) {
    return false;
  }
  return aim
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .includes("bsdiff");
};

/**
 * Parse the RFC-3229 / Expo patch-negotiation headers off a bundle/asset request.
 * Absent `a-im` => client does NOT support patches => caller MUST serve full bundle.
 */
export const parsePatchRequest = (headers: Headers): PatchRequest => ({
  supportsBsdiff: supportsBsdiff(headers.get("a-im")),
  currentUpdateId: lowerOrUndefined(headers.get("expo-current-update-id")),
  embeddedUpdateId: lowerOrUndefined(headers.get("expo-embedded-update-id")),
  requestedUpdateId: lowerOrUndefined(headers.get("expo-requested-update-id")),
  runtimeVersion: toOptional(headers.get("expo-runtime-version")),
  platform: parsePlatform(headers.get("expo-platform")),
});

/**
 * Whether the request is the CLI fetching a patch base at publish time
 * (PATCH_BASE_FETCH_HEADER), not a device downloading an update. Served the
 * same; only delivery analytics leaves it out.
 */
export const isPatchBaseFetch = (headers: Headers): boolean =>
  headers.get(PATCH_BASE_FETCH_HEADER)?.trim().toLowerCase() === PATCH_BASE_FETCH_PURPOSE;

/**
 * Patch-base candidates for a target update id: ONLY the device's
 * `currentUpdateId`, lowercased, dropped when undefined or equal to the target
 * (a self-patch is meaningless). The caller probes R2 for that base.
 *
 * SDK-56 clients validate that the response's `expo-base-update-id` equals their
 * currently-launched update (FileDownloader.validatePatchResponseMetadata) and
 * REJECT any other base — including the embedded build-time update. Offering an
 * embedded base would only ever produce a guaranteed-rejected patch plus a wasted
 * round trip, so it is intentionally excluded.
 */
export const selectPatchCandidates = (
  request: PatchRequest,
  toUpdateId: string,
): readonly string[] => {
  const target = toUpdateId.toLowerCase();
  const lowered = [request.currentUpdateId]
    .flatMap((candidate) => (candidate ? [candidate.toLowerCase()] : []))
    .filter((candidate) => candidate !== target);
  return [...new Set(lowered)];
};

/**
 * Whether a FULL bundle answered to this request may go into a shared cache.
 *
 * Workers Cache keys a stored response by URL plus the values of the request
 * headers it names in `Vary` (`a-im`, `expo-current-update-id`,
 * `expo-embedded-update-id`). A full bundle answered to a request that could
 * have taken a patch (bsdiff offered, and a usable base) is only a fallback —
 * the patch was missing (it uploads after the update row lands) or its read
 * failed. Stored, it would answer every later request with the same headers —
 * every device on that base — for the full immutable TTL, so the patch would
 * never be served to them. Only a request that can never get a patch, whatever
 * R2 holds, may share the cached copy. `expo-platform` is not in `Vary`, so it
 * is deliberately ignored here: a request without it shares a variant with one
 * that has it.
 */
export const isFullBundleSharedCacheable = (request: PatchRequest, toUpdateId: string): boolean =>
  !request.supportsBsdiff || selectPatchCandidates(request, toUpdateId).length === 0;

/** Why a full bundle was served instead of a patch (see application/resolve-bundle.ts). */
export type PatchFallback = "not-attempted" | "missing" | "failed";

/**
 * How a FULL bundle response may be cached:
 *
 * - `immutable`: no request with these `Vary` inputs can ever get a patch, so
 *   the content-addressed bytes are shared for a year.
 * - `short`: it could have been a patch, but none is in R2 yet (patches upload
 *   after the update row, and some projects never upload one). Shared for a
 *   few minutes, so a fleet downloading a fresh update still hits the edge,
 *   and a patch uploaded later is served once the copy expires.
 * - `private`: the patch read FAILED. Kept out of shared caches so the next
 *   request tries the patch again.
 */
export type FullBundleCachePolicy = "immutable" | "short" | "private";

export const fullBundleCachePolicy = (
  request: PatchRequest,
  toUpdateId: string,
  patchFallback: PatchFallback,
): FullBundleCachePolicy => {
  if (isFullBundleSharedCacheable(request, toUpdateId)) {
    return "immutable";
  }
  return patchFallback === "failed" ? "private" : "short";
};

/**
 * Response headers declaring a bsdiff patch body (RFC 3229 IM header +
 * the base update the patch was computed against).
 */
export const patchResponseHeaders = (baseUpdateId: string): Readonly<Record<string, string>> => ({
  im: "bsdiff",
  "expo-base-update-id": baseUpdateId.toLowerCase(),
});

/**
 * Validate an asset/bundle request's runtime version against the requested
 * update's runtime version (expo-updates 56.0.6 sends `expo-runtime-version` on
 * asset requests). Absent header => valid (backward compat with pre-56.0.6
 * clients); present + mismatch => invalid (prevents cross-runtime confusion).
 */
export const validateAssetRuntime = (params: {
  readonly headerRuntimeVersion: string | undefined;
  readonly updateRuntimeVersion: string;
}): boolean => {
  if (params.headerRuntimeVersion === undefined) {
    return true;
  }
  return params.headerRuntimeVersion === params.updateRuntimeVersion;
};
