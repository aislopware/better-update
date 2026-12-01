import { toResponse } from "./bundle";

import type { BundleResolution } from "../application/resolve-bundle";
import type { StoredBlob } from "../cloudflare/asset-storage";
import type { FullBundleCachePolicy } from "../protocol/patch-negotiation";

// Item 3: opt-in HTTP 226 IM Used for bsdiff patch responses. `toResponse` is
// the pure status/header selector — it maps a resolved BundleResolution to a
// Response given the EMIT_HTTP_226 flag. Default (flag off) keeps 200 for
// patches (the device accepts both 200 and 226; some proxy caches mishandle
// 226, so 200 is the safe default). The patch im:bsdiff + expo-base-update-id
// headers are identical regardless of status. This is framework-free pure
// logic, so no Effect runtime is needed.

const blob = (size: number): StoredBlob => ({
  body: null,
  size,
  etag: null,
  contentType: "application/octet-stream",
  uploaded: null,
  checksumSha256Base64: null,
});

const patchResolution: BundleResolution = {
  kind: "patch",
  baseUpdateId: "AAAA1111-0000-0000-0000-000000000000",
  blob: blob(4),
};

const fullResolution: BundleResolution = {
  kind: "full",
  blob: blob(8),
  patchFallback: "not-attempted",
};

const notFoundResolution: BundleResolution = { kind: "not-found" };

const CACHE_TAGS = "project:proj-1,update:bbbb2222-0000-0000-0000-000000000000";

const respond = (emit226: boolean, policy: FullBundleCachePolicy = "immutable") =>
  toResponse({ emit226, cacheTags: CACHE_TAGS, cachePolicy: () => policy });

describe("bundle toResponse — Item 3 HTTP 226 opt-in", () => {
  describe("flag OFF (default)", () => {
    it("patch serves 200 + im:bsdiff + lowercased expo-base-update-id", () => {
      const response = respond(false)(patchResolution);
      expect(response.status).toBe(200);
      expect(response.headers.get("im")).toBe("bsdiff");
      // baseUpdateId is lowercased in the patch headers.
      expect(response.headers.get("expo-base-update-id")).toBe(
        "aaaa1111-0000-0000-0000-000000000000",
      );
      expect(response.headers.get("content-type")).toBe("application/octet-stream");
      expect(response.headers.get("content-length")).toBe("4");
    });

    it("full bundle serves 200 with no patch headers", () => {
      const response = respond(false)(fullResolution);
      expect(response.status).toBe(200);
      expect(response.headers.get("im")).toBeNull();
      expect(response.headers.get("expo-base-update-id")).toBeNull();
      expect(response.headers.get("content-length")).toBe("8");
    });
  });

  describe("flag ON", () => {
    it("patch serves 226 IM Used, headers unchanged", () => {
      const response = respond(true)(patchResolution);
      expect(response.status).toBe(226);
      // The opt-in flag only changes the status line — the patch headers + body
      // contract is byte-for-byte identical to the 200 path.
      expect(response.headers.get("im")).toBe("bsdiff");
      expect(response.headers.get("expo-base-update-id")).toBe(
        "aaaa1111-0000-0000-0000-000000000000",
      );
      expect(response.headers.get("content-length")).toBe("4");
    });

    it("full bundle still serves 200 regardless of the flag", () => {
      const response = respond(true)(fullResolution);
      expect(response.status).toBe(200);
      expect(response.headers.get("im")).toBeNull();
    });
  });

  it("not-found maps to 404 in both flag states", () => {
    expect(respond(false)(notFoundResolution).status).toBe(404);
    expect(respond(true)(notFoundResolution).status).toBe(404);
  });
});

// A-IM cache safety: the SAME bundle URL returns a patch OR a full body depending
// on the request's `a-im` (and the base ids). Without Vary, an HTTP cache could
// replay a cached patch body for a later no-`a-im` request → the device treats the
// patch as a full bundle, fails its SHA-256 check, and bricks. Vary keys the cache
// on the negotiation inputs; patches additionally opt out of caching entirely.
describe("bundle toResponse — Vary + cache-control", () => {
  const VARY = "a-im, expo-current-update-id, expo-embedded-update-id";

  it("sets Vary on the negotiation inputs for full bundles", () => {
    expect(respond(false)(fullResolution).headers.get("vary")).toBe(VARY);
  });

  it("sets Vary on patch responses too", () => {
    expect(respond(false)(patchResolution).headers.get("vary")).toBe(VARY);
    expect(respond(true)(patchResolution).headers.get("vary")).toBe(VARY);
  });

  it("keeps full bundles immutable-cacheable (content-addressed by hash)", () => {
    expect(respond(false)(fullResolution).headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("makes patch responses non-cacheable (no-store) under both 200 and 226", () => {
    expect(respond(false)(patchResolution).headers.get("cache-control")).toBe("no-store");
    expect(respond(true)(patchResolution).headers.get("cache-control")).toBe("no-store");
  });
});

// Workers Cache integration: full bundles are the only bundle responses a
// front cache may store, so they carry Cache-Tag for explicit-delete purging;
// patches (no-store) and 404s must not advertise tags or cacheability.
describe("bundle toResponse — Workers Cache tags", () => {
  it("tags full bundles with the project + update cache tags", () => {
    expect(respond(false)(fullResolution).headers.get("cache-tag")).toBe(CACHE_TAGS);
  });

  it("does not tag patch responses (never stored)", () => {
    expect(respond(false)(patchResolution).headers.get("cache-tag")).toBeNull();
    expect(respond(true)(patchResolution).headers.get("cache-tag")).toBeNull();
  });

  it("shares a full bundle briefly, tagged, while its patch is not uploaded yet", () => {
    const response = respond(false, "short")({ ...fullResolution, patchFallback: "missing" });
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(response.headers.get("cache-tag")).toBe(CACHE_TAGS);
  });

  // A failed patch read must not pin that device cohort to the full bundle.
  it("keeps a full bundle out of shared caches when the patch read failed", () => {
    const response = respond(false, "private")({ ...fullResolution, patchFallback: "failed" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(response.headers.get("cache-tag")).toBeNull();
    expect(response.headers.get("vary")).toBe(
      "a-im, expo-current-update-id, expo-embedded-update-id",
    );
  });

  it("keeps the 404 non-cacheable and untagged", () => {
    const response = respond(false)(notFoundResolution);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("cache-tag")).toBeNull();
  });
});
