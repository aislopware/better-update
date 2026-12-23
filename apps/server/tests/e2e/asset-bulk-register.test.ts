import { env } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";
import { testAsset } from "../helpers/test-asset";

/**
 * Regression guard for the D1 100-bound-parameter ceiling on `/api/assets/upload`.
 * A first publish registers EVERY asset as new, so the `findByHashes` IN (...)
 * list and the `insertBatch` statement count both scale with the request. Before
 * chunking, a request with >100 assets blew D1's per-statement parameter cap on
 * real D1 and surfaced as an opaque 500 ("Decode error" client-side). This
 * exercises a >100-asset batch and asserts every asset round-trips, dedup works
 * across chunk boundaries, and nothing 500s.
 *
 * Local D1 (miniflare) does not enforce the 100-param platform cap, so this also
 * functions as a correctness guard for the chunk/concat/dedup logic itself.
 */
const { parseCookies, post } = setupE2EWorker();

// comfortably past the 100-param ceiling and >1 chunk
const ASSET_COUNT = 250;

const bulkAsset = (index: number) => testAsset(`bulk-asset-${index}`);

describe("Bulk asset registration (D1 param ceiling)", () => {
  let cookies: string;
  let projectId: string;

  it("bootstraps a user, org, and project", async () => {
    const signup = await post("/api/auth/sign-up/email", {
      name: "Bulk Asset User",
      email: "bulk-asset-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(signup.status).toBe(200);
    cookies = parseCookies(signup);
    expect(cookies).toMatch(/./u);

    const org = await post(
      "/api/auth/organization/create",
      { name: "Bulk Asset Org", slug: "bulk-asset-org" },
      { cookie: cookies },
    );
    expect(org.status).toBe(200);
    const { id: organizationId } = await org.json();
    cookies = parseCookies(org) || cookies;

    const active = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookies },
    );
    expect(active.status).toBe(200);
    cookies = parseCookies(active) || cookies;

    const project = await post(
      "/api/projects",
      { name: "Bulk Asset Project", slug: "bulk-asset" },
      { cookie: cookies },
    );
    expect(project.status).toBe(201);
    const projectBody = await project.json();
    projectId = projectBody.id as string;
  });

  it("registers a >100-asset batch in one request without hitting the D1 param ceiling", async () => {
    const assets = Array.from({ length: ASSET_COUNT }, (_, index) => bulkAsset(index));

    const response = await post("/api/assets/upload", { projectId, assets }, { cookie: cookies });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.uploaded).toHaveLength(ASSET_COUNT);
    expect(body.deduplicated).toStrictEqual([]);
    // Every requested hash gets exactly one presigned slot back, across chunks.
    expect(new Set(body.uploaded.map((entry: { hash: string }) => entry.hash))).toStrictEqual(
      new Set(assets.map((asset) => asset.hash)),
    );
  });

  it("returns the same slots for a retry, across chunks", async () => {
    // `findByHashes` must scan every chunk: a row it misses would be inserted
    // again, and its hash could never be reported as already uploaded.
    const assets = Array.from({ length: ASSET_COUNT }, (_, index) => bulkAsset(index));
    await env.DB.prepare(`UPDATE "assets" SET "byte_size" = 1 WHERE "hash" = ?`)
      .bind(assets.at(-1)?.hash)
      .run();

    const response = await post("/api/assets/upload", { projectId, assets }, { cookie: cookies });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.uploaded).toHaveLength(ASSET_COUNT - 1);
    expect(body.deduplicated).toStrictEqual([assets.at(-1)?.hash]);
  });
});
