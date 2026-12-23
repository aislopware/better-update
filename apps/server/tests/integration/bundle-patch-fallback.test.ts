import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";

import worker from "../../src";
import { incomingRequest } from "../helpers/incoming-request";

// A bsdiff patch is an optimization over a full bundle the route can always
// serve. These suites run the real route + handler + repo stack against local
// D1 + R2 and check two things: a failing patch read degrades to the full
// bundle (fast, recorded as `full`) instead of a 500, and a full bundle served
// to a patch-capable request never lands in the Workers Cache entry that later
// patch-capable requests with the same headers would be answered from.

const BASE = "http://localhost";
const FULL_BUNDLE_BYTES = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
const PATCH_BYTES = new Uint8Array([255, 238, 221, 204]);

// The patch read gives up and falls back well inside this; the old policy
// retried R2 for ~2 s and then answered 500.
const FALLBACK_BUDGET_MS = 1500;

type DataPoint = Parameters<AnalyticsEngineDataset["writeDataPoint"]>[0];

const recordingDataset = () => {
  const points: DataPoint[] = [];
  const dataset = {
    writeDataPoint: (point: DataPoint) => {
      points.push(point);
    },
  };
  return { points, dataset };
};

// Only `get` is reached by the bundle route. Patch keys take the injected
// behaviour; every other key reads the real local bucket.
const patchFaultBucket = (onPatchGet: () => Promise<R2ObjectBody | null>) =>
  ({
    get: async (key: string) =>
      key.startsWith("patches/") ? onPatchGet() : env.ASSETS_BUCKET.get(key),
  }) as unknown as R2Bucket;

const fetchBundle = async (params: {
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly overrides: Partial<Env>;
}): Promise<Response> => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    incomingRequest(`${BASE}${params.path}`, { headers: params.headers }),
    { ...env, ...params.overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
};

const bytesOf = async (response: Response): Promise<Uint8Array> =>
  new Uint8Array(await response.arrayBuffer());

describe("bundle route — patch failures fall back to the full bundle", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const projectId = `proj-pf-${suffix}`;
  const branchId = `branch-pf-${suffix}`;
  const fromUpdateId = `aaaaaaaa-3333-0000-0000-${suffix}00000000`;
  const toUpdateId = `bbbbbbbb-3333-0000-0000-${suffix}00000000`;
  const launchHash = `launch-pf-${suffix}`;
  const runtimeVersion = "13.0.0";
  const path = `/manifest/${projectId}/bundle/${toUpdateId}/${launchHash}`;
  const patchHeaders = {
    "a-im": "bsdiff",
    "expo-platform": "ios",
    "expo-runtime-version": runtimeVersion,
    "expo-current-update-id": fromUpdateId,
  };

  beforeAll(async () => {
    await env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'PF Org', ?, '2024-01-01')`,
    )
      .bind(`org-pf-${suffix}`, `org-pf-${suffix}`)
      .run();
    await env.DB.prepare(
      `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'PF Project', ?, '2024-01-01T00:00:00.000Z')`,
    )
      .bind(projectId, `org-pf-${suffix}`, `app-pf-${suffix}`)
      .run();
    await env.DB.prepare(
      `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, 'main', '2024-01-01T00:00:00.000Z')`,
    )
      .bind(branchId, projectId)
      .run();
    await env.DB.prepare(
      `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at") VALUES (?, 'application/javascript', 'js', 2048, ?, '2024-01-10T00:00:00.000Z')`,
    )
      .bind(launchHash, `assets/${launchHash}`)
      .run();
    await env.DB.prepare(
      `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "is_rollback", "created_at") VALUES (?, ?, ?, 'ios', 'pf', '{}', ?, 0, '2024-01-15T10:00:00.000Z')`,
    )
      .bind(toUpdateId, branchId, runtimeVersion, `group-${toUpdateId}`)
      .run();
    await env.DB.prepare(
      `INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch") VALUES (?, 'bundle', ?, 1)`,
    )
      .bind(toUpdateId, launchHash)
      .run();
    await env.ASSETS_BUCKET.put(`assets/${launchHash}`, FULL_BUNDLE_BYTES);
    await env.ASSETS_BUCKET.put(
      `patches/${projectId}/${runtimeVersion}/ios/${fromUpdateId}__${toUpdateId}.bsdiff`,
      PATCH_BYTES,
    );
  });

  it("serves the full bundle, fast, when the patch read keeps failing", async () => {
    const analytics = recordingDataset();
    const startedAt = Date.now();
    const response = await fetchBundle({
      path,
      headers: patchHeaders,
      overrides: {
        ASSETS_BUCKET: patchFaultBucket(async () => {
          throw new Error("R2 unavailable");
        }),
        DELIVERY_ANALYTICS: analytics.dataset,
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("im")).toBeNull();
    expect(response.headers.get("expo-base-update-id")).toBeNull();
    await expect(bytesOf(response)).resolves.toStrictEqual(FULL_BUNDLE_BYTES);
    expect(Date.now() - startedAt).toBeLessThan(FALLBACK_BUDGET_MS);
    expect(analytics.points).toHaveLength(1);
    expect(analytics.points[0]?.blobs?.[3]).toBe("full");
    expect(analytics.points[0]?.blobs?.[7]).toBe("failed");
  });

  // The 1 s read budget is pinned with TestClock in src/cloudflare/r2-live.test.ts.
  // A read that is never abandoned fails here on the vitest timeout.
  it("serves the full bundle when the patch read hangs", async () => {
    const analytics = recordingDataset();
    const response = await fetchBundle({
      path,
      headers: patchHeaders,
      overrides: {
        ASSETS_BUCKET: patchFaultBucket(
          async () =>
            new Promise<never>(() => {
              // Never settles: a hung R2 call.
            }),
        ),
        DELIVERY_ANALYTICS: analytics.dataset,
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("im")).toBeNull();
    await expect(bytesOf(response)).resolves.toStrictEqual(FULL_BUNDLE_BYTES);
    expect(analytics.points[0]?.blobs?.[3]).toBe("full");
    expect(analytics.points[0]?.blobs?.[7]).toBe("failed");
  });

  it("recovers the patch when only the first read fails", async () => {
    const analytics = recordingDataset();
    const reads = { count: 0 };
    const response = await fetchBundle({
      path,
      headers: patchHeaders,
      overrides: {
        ASSETS_BUCKET: patchFaultBucket(async () => {
          reads.count += 1;
          return reads.count === 1
            ? Promise.reject(new Error("transient"))
            : env.ASSETS_BUCKET.get(
                `patches/${projectId}/${runtimeVersion}/ios/${fromUpdateId}__${toUpdateId}.bsdiff`,
              );
        }),
        DELIVERY_ANALYTICS: analytics.dataset,
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("im")).toBe("bsdiff");
    await expect(bytesOf(response)).resolves.toStrictEqual(PATCH_BYTES);
    expect(analytics.points[0]?.blobs?.[3]).toBe("patch");
  });

  it("records a missing patch as a `full` delivery with a `missing` fallback", async () => {
    const analytics = recordingDataset();
    const response = await fetchBundle({
      path,
      headers: {
        ...patchHeaders,
        "expo-current-update-id": `dddddddd-3333-0000-0000-${suffix}00000000`,
      },
      overrides: { DELIVERY_ANALYTICS: analytics.dataset },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("im")).toBeNull();
    await expect(bytesOf(response)).resolves.toStrictEqual(FULL_BUNDLE_BYTES);
    expect(analytics.points[0]?.blobs?.[3]).toBe("full");
    expect(analytics.points[0]?.blobs?.[7]).toBe("missing");
  });

  // The CLI downloads earlier bundles at publish time to compute patches. That
  // is not a device: counting it inflated Full Bundle downloads and bytes on
  // every publish and dragged the patch rate down.
  it("serves the CLI's patch-base fetch without counting it as a delivery", async () => {
    const analytics = recordingDataset();
    const response = await fetchBundle({
      path,
      headers: { "better-update-fetch-purpose": "patch-base" },
      overrides: { DELIVERY_ANALYTICS: analytics.dataset },
    });

    expect(response.status).toBe(200);
    await expect(bytesOf(response)).resolves.toStrictEqual(FULL_BUNDLE_BYTES);
    expect(analytics.points).toStrictEqual([]);
  });

  it("still counts a plain full-bundle download", async () => {
    const analytics = recordingDataset();
    const response = await fetchBundle({
      path,
      headers: {},
      overrides: { DELIVERY_ANALYTICS: analytics.dataset },
    });

    expect(response.status).toBe(200);
    await response.arrayBuffer();
    expect(analytics.points).toHaveLength(1);
    expect(analytics.points[0]?.blobs?.[3]).toBe("full");
  });

  // Workers Cache honours Vary, so a full bundle answered to a patch-capable
  // request is stored under that request's (a-im, current, embedded) variant —
  // public, immutable, for a year, across deploys. Every later device on the
  // same base would then get the full bundle from cache even once the patch
  // exists (patches upload AFTER the update row lands, and a transient R2 error
  // now falls back too). Those responses must stay out of the shared cache.
  it("keeps a patch-capable full fallback out of the shared cache", async () => {
    const missing = await fetchBundle({
      path,
      headers: {
        ...patchHeaders,
        "expo-current-update-id": `eeeeeeee-3333-0000-0000-${suffix}00000000`,
      },
      overrides: {},
    });
    const failed = await fetchBundle({
      path,
      headers: patchHeaders,
      overrides: {
        ASSETS_BUCKET: patchFaultBucket(async () => {
          throw new Error("R2 unavailable");
        }),
      },
    });

    for (const response of [missing, failed]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("im")).toBeNull();
    }
    // Not uploaded yet: shared for minutes, so a later patch still gets served.
    expect(missing.headers.get("cache-control")).toBe("public, max-age=300");
    expect(missing.headers.get("cache-tag")).toBe(`project:${projectId},update:${toUpdateId}`);
    // A failed read: never shared, so the next request retries the patch.
    expect(failed.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(failed.headers.get("cache-tag")).toBeNull();
  });

  it("still lets a request that cannot take a patch share the cached full bundle", async () => {
    const legacy = await fetchBundle({
      path,
      headers: { "expo-platform": "ios", "expo-current-update-id": fromUpdateId },
      overrides: {},
    });
    // a-im offered but the device is already on the target: no possible base.
    const selfBase = await fetchBundle({
      path,
      headers: { "a-im": "bsdiff", "expo-platform": "ios", "expo-current-update-id": toUpdateId },
      overrides: {},
    });

    for (const response of [legacy, selfBase]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(response.headers.get("cache-tag")).toBe(`project:${projectId},update:${toUpdateId}`);
    }
  });
});
