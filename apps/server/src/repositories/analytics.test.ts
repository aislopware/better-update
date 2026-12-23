import { Effect, Layer } from "effect";

import { AnalyticsEngine, AnalyticsUnavailable } from "../cloudflare/analytics-engine";
import { AnalyticsRepo, AnalyticsRepoLive } from "./analytics";

import type { AERow } from "../cloudflare/analytics-engine";
import type { AnalyticsRepository } from "./analytics";

const PROJECT_ID = "11111111-2222-3333-4444-555555555555";
const UPDATE_ID = "66666666-7777-8888-9999-000000000000";

const datasets = {
  updates: "update_events",
  deliveries: "delivery_events",
  desktop: "desktop_events",
};

/** A stub AE that answers every query from one canned row set. */
const stubEngine = (rows: readonly AERow[]) =>
  Layer.succeed(AnalyticsEngine, {
    datasets: Effect.succeed(datasets),
    query: () => Effect.succeed(rows),
  });

/**
 * A stub AE that answers each query with the rows of the first route whose
 * fragment (a SELECT alias) it contains, and records the SQL it was sent.
 */
const routedEngine = (routes: readonly (readonly [string, readonly AERow[]])[]) => {
  const queries: string[] = [];
  return {
    queries,
    /** The one query selecting `fragment`. */
    sqlFor: (fragment: string) => queries.find((sql) => sql.includes(fragment)),
    layer: Layer.succeed(AnalyticsEngine, {
      datasets: Effect.succeed(datasets),
      query: (sql) => {
        queries.push(sql);
        return Effect.succeed(routes.find(([fragment]) => sql.includes(fragment))?.[1] ?? []);
      },
    }),
  };
};

/** A stub AE that is down — the case the `unavailable` flag exists for. */
const downEngine = Layer.succeed(AnalyticsEngine, {
  datasets: Effect.succeed(datasets),
  query: () =>
    Effect.fail(
      new AnalyticsUnavailable({ reason: "Analytics Engine returned HTTP 403", cause: undefined }),
    ),
});

const runRepo = async <Result>(
  engine: Layer.Layer<AnalyticsEngine>,
  use: (repo: AnalyticsRepository) => Effect.Effect<Result>,
): Promise<Result> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const repo = yield* AnalyticsRepo;
      return yield* use(repo);
    }).pipe(Effect.provide(AnalyticsRepoLive.pipe(Layer.provide(engine)))),
  );

describe("AnalyticsRepo when Analytics Engine is unreachable", () => {
  // Zeros with no flag are indistinguishable from a project nobody runs, which
  // is what made a missing CLOUDFLARE_API_TOKEN invisible.
  it("degrades adoption to an empty result flagged unavailable", async () => {
    const result = await runRepo(downEngine, (repo) => repo.getAdoption({ projectId: PROJECT_ID }));

    expect(result).toStrictEqual({ updates: [], unavailable: true });
  });

  it("degrades platform metrics to an empty result flagged unavailable", async () => {
    const result = await runRepo(downEngine, (repo) =>
      repo.getPlatformMetrics({ projectId: PROJECT_ID }),
    );

    expect(result).toStrictEqual({ platforms: [], unavailable: true });
  });

  it("keeps the requested channel name on the unavailable result", async () => {
    const result = await runRepo(downEngine, (repo) =>
      repo.getChannelMetrics({ projectId: PROJECT_ID, channel: "production" }),
    );

    expect(result.channel).toBe("production");
    expect(result.unavailable).toBe(true);
    expect(result.totalRequests).toBe(0);
  });

  it("degrades delivery metrics to zeros flagged unavailable", async () => {
    const result = await runRepo(downEngine, (repo) =>
      repo.getDeliveryMetrics({ projectId: PROJECT_ID }),
    );

    expect(result).toStrictEqual({
      downloads: 0,
      patchDownloads: 0,
      fullDownloads: 0,
      notFound: 0,
      bytesServed: 0,
      patchEligibleRequests: 0,
      unavailable: true,
    });
  });
});

describe("AnalyticsRepo.getAdoption", () => {
  it("counts devices served a manifest and marks the times as UTC", async () => {
    const engine = routedEngine([
      [
        "AS first_seen",
        [
          {
            updateId: UPDATE_ID,
            total_requests: "40",
            unique_devices: "12",
            first_seen: "2026-03-25 10:00:00",
            last_seen: "2026-03-29T18:00:00Z",
          },
        ],
      ],
    ]);
    const result = await runRepo(engine.layer, (repo) =>
      repo.getAdoption({ projectId: PROJECT_ID }),
    );

    expect(result).toStrictEqual({
      updates: [
        {
          updateId: UPDATE_ID,
          devices: 12,
          firstSeen: "2026-03-25T10:00:00Z",
          // Already carries a zone, so it is left as it is.
          lastSeen: "2026-03-29T18:00:00Z",
        },
      ],
      unavailable: false,
    });
    expect(engine.sqlFor("AS first_seen")).toContain(`blob1 = '${PROJECT_ID}'`);
    expect(engine.sqlFor("AS first_seen")).toContain("blob7 = 'manifest'");
  });
});

describe("AnalyticsRepo.getUpdateMetrics", () => {
  it("sums the response types and marks each hour as UTC", async () => {
    const engine = routedEngine([
      [
        "AS response_type",
        [
          { response_type: "manifest", count: "30" },
          { response_type: "directive", count: "2" },
          { response_type: "no_update", count: "1" },
        ],
      ],
      ["AS hour", [{ hour: "2026-03-25 00:00:00", requests: "33" }]],
      ["AS unique_devices", [{ unique_devices: "9" }]],
    ]);
    const result = await runRepo(engine.layer, (repo) =>
      repo.getUpdateMetrics({ projectId: PROJECT_ID, updateId: UPDATE_ID }),
    );

    expect(result).toStrictEqual({
      updateId: UPDATE_ID,
      totalRequests: 33,
      uniqueDevices: 9,
      byResponseType: { manifest: 30, directive: 2, noUpdate: 1 },
      timeSeries: [{ timestamp: "2026-03-25T00:00:00Z", requests: 33 }],
      unavailable: false,
    });
    expect(engine.queries).toHaveLength(3);
    expect(engine.queries.every((sql) => sql.includes(`blob1 = '${PROJECT_ID}'`))).toBe(true);
    expect(engine.queries.every((sql) => sql.includes(`blob4 = '${UPDATE_ID}'`))).toBe(true);
  });

  // "No update" checks carry an empty update id: querying a malformed id as ''
  // would report the whole project's idle checks as this update's traffic.
  it("reports no traffic for an id that is not an update id, without asking", async () => {
    const engine = routedEngine([
      ["AS response_type", [{ response_type: "no_update", count: "99" }]],
    ]);
    const result = await runRepo(engine.layer, (repo) =>
      repo.getUpdateMetrics({ projectId: PROJECT_ID, updateId: "not-an-update" }),
    );

    expect(engine.queries).toStrictEqual([]);
    expect(result.updateId).toBe("not-an-update");
    expect(result.totalRequests).toBe(0);
    expect(result.unavailable).toBe(false);
  });
});

describe("AnalyticsRepo.getChannelMetrics", () => {
  it.each(["production", "feature/login", "QA Team", "đội-ngũ", "x".repeat(80)])(
    "asks for the channel by its own name: %s",
    async (channel) => {
      const engine = routedEngine([
        [
          "AS response_type",
          [
            { response_type: "manifest", count: "5" },
            { response_type: "no_update", count: "15" },
          ],
        ],
        ["AS total_requests", [{ total_requests: "20", unique_devices: "8" }]],
      ]);
      const result = await runRepo(engine.layer, (repo) =>
        repo.getChannelMetrics({ projectId: PROJECT_ID, channel }),
      );

      expect(result).toStrictEqual({
        channel,
        totalRequests: 20,
        uniqueDevices: 8,
        responseTypeDistribution: { manifest: 5, directive: 0, noUpdate: 15 },
        unavailable: false,
      });
      expect(engine.queries).toHaveLength(2);
      expect(engine.queries.every((sql) => sql.includes(`blob2 = '${channel}'`))).toBe(true);
    },
  );

  it.each(["it's", String.raw`back\slash`, "line\nbreak", ""])(
    "says it could not look up a name it cannot quote: %j",
    async (channel) => {
      const engine = routedEngine([]);
      const result = await runRepo(engine.layer, (repo) =>
        repo.getChannelMetrics({ projectId: PROJECT_ID, channel }),
      );

      expect(engine.queries).toStrictEqual([]);
      expect(result.channel).toBe(channel);
      expect(result.unavailable).toBe(true);
    },
  );
});

describe("AnalyticsRepo.getPlatformMetrics", () => {
  it("maps requests and devices per platform", async () => {
    const engine = routedEngine([
      [
        "AS platform",
        [
          { platform: "ios", requests: "40", unique_devices: "12" },
          { platform: "android", requests: "10", unique_devices: "3" },
        ],
      ],
    ]);
    const result = await runRepo(engine.layer, (repo) =>
      repo.getPlatformMetrics({ projectId: PROJECT_ID }),
    );

    expect(result).toStrictEqual({
      platforms: [
        { platform: "ios", requests: 40, devices: 12 },
        { platform: "android", requests: 10, devices: 3 },
      ],
      unavailable: false,
    });
    expect(engine.sqlFor("AS platform")).toContain("blob5 AS platform");
  });
});

describe("AnalyticsRepo.getDeliveryMetrics", () => {
  it("reports an empty dataset as available with zeros", async () => {
    const result = await runRepo(stubEngine([]), (repo) =>
      repo.getDeliveryMetrics({ projectId: PROJECT_ID }),
    );

    expect(result.unavailable).toBe(false);
    expect(result.downloads).toBe(0);
  });

  it("splits patch and full into downloads and leaves 404s out of both", async () => {
    const engine = routedEngine([
      [
        "AS delivery_kind",
        [
          { delivery_kind: "patch", count: "30", bytes: "3000" },
          { delivery_kind: "full", count: "10", bytes: "50000" },
          { delivery_kind: "not_found", count: "4", bytes: "0" },
        ],
      ],
      ["AS eligible", [{ eligible: "36" }]],
    ]);
    const result = await runRepo(engine.layer, (repo) =>
      repo.getDeliveryMetrics({ projectId: PROJECT_ID }),
    );

    expect(result.patchDownloads).toBe(30);
    expect(result.fullDownloads).toBe(10);
    expect(result.downloads).toBe(40);
    expect(result.notFound).toBe(4);
    expect(result.bytesServed).toBe(53_000);
    expect(result.patchEligibleRequests).toBe(36);
    expect(engine.queries.every((sql) => sql.includes("FROM delivery_events"))).toBe(true);
    // Only clients that asked for a patch count towards the hit rate.
    expect(engine.sqlFor("AS eligible")).toContain("blob7 = '1'");
  });

  it("ignores a delivery kind it does not know", async () => {
    const result = await runRepo(
      stubEngine([{ delivery_kind: "future", count: "9", bytes: "9" }]),
      (repo) => repo.getDeliveryMetrics({ projectId: PROJECT_ID }),
    );

    expect(result.downloads).toBe(0);
    expect(result.bytesServed).toBe(0);
  });
});

describe("AnalyticsRepo desktop metrics", () => {
  const desktopRoutes: readonly (readonly [string, readonly AERow[]])[] = [
    [
      "AS updater",
      [
        { platform: "windows", updater: "electron", checks: "30" },
        { platform: "macos", updater: "sparkle", checks: "12" },
      ],
    ],
    ["AS installs", [{ installs: "7" }]],
    ["AS version", [{ platform: "windows", version: "1.2.0", checks: "25" }]],
    [
      "AS release_id",
      [
        { release_id: "rel-a", transfer: "full", count: "4", bytes: "4000" },
        { release_id: "rel-a", transfer: "range", count: "40", bytes: "900" },
        { release_id: "rel-a", transfer: "blockmap", count: "2", bytes: "50" },
        { release_id: "rel-b", transfer: "full", count: "9", bytes: "9000" },
        { release_id: "", transfer: "full", count: "1", bytes: "1" },
      ],
    ],
  ];

  it("sums checks, counts whole downloads only and adds every transfer's bytes", async () => {
    const engine = routedEngine(desktopRoutes);
    const result = await runRepo(engine.layer, (repo) =>
      repo.getDesktopMetrics({ projectId: PROJECT_ID, period: "30d" }),
    );

    expect(result).toStrictEqual({
      checks: 42,
      installs: 7,
      updaters: [
        { platform: "windows", updater: "electron", checks: 30 },
        { platform: "macos", updater: "sparkle", checks: 12 },
      ],
      clientVersions: [{ platform: "windows", version: "1.2.0", checks: 25 }],
      releases: [
        { releaseId: "rel-b", downloads: 9, bytes: 9000 },
        { releaseId: "rel-a", downloads: 4, bytes: 4950 },
      ],
      unavailable: false,
    });
    // Installs leave out the shared bucket of checks that carried no install id.
    expect(engine.sqlFor("AS installs")).toContain(`index1 != '${PROJECT_ID}:'`);
    expect(engine.queries.every((sql) => sql.includes("FROM desktop_events"))).toBe(true);
    expect(engine.queries.every((sql) => sql.includes("INTERVAL '30' DAY"))).toBe(true);
  });

  it("degrades to an empty result flagged unavailable", async () => {
    const result = await runRepo(downEngine, (repo) =>
      repo.getDesktopMetrics({ projectId: PROJECT_ID }),
    );

    expect(result).toStrictEqual({
      checks: 0,
      installs: 0,
      updaters: [],
      clientVersions: [],
      releases: [],
      unavailable: true,
    });
  });
});
