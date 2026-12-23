import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";

import { provideCloudflareEnv } from "../../src/cloudflare/context";
import { BuildRepo, BuildRepoLive } from "../../src/repositories/builds";
import {
  DesktopReleaseRepo,
  DesktopReleaseRepoLive,
} from "../../src/repositories/desktop-releases";
import { UpdateRepo, UpdateRepoLive } from "../../src/repositories/updates";

// D1 bills and limits the rows a query reads, not the rows it returns. A LIMIT
// that is never reached or a column computed for skipped rows gives the right
// answer and still reads a project's whole history, so these queries run on a
// short and on a long history and have to read as much of both.

const FEED_LIMIT = 25;
const CHANNELS = ["beta", "latest", "nightly"];
const SHORT = 30;
const LONG = 150;

const suffix = crypto.randomUUID().slice(0, 8);
const organizationId = `org-rows-${suffix}`;
const short = `proj-rows-short-${suffix}`;
const long = `proj-rows-long-${suffix}`;

const at = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
const range = (length: number) => Array.from({ length }, (_unused, index) => index);

const insertRows = async (table: string, rows: readonly Record<string, string | number>[]) => {
  const columns = Object.keys(rows[0] ?? {});
  await env.DB.prepare(
    `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")}) SELECT ${columns.map((column) => `"value" ->> '${column}'`).join(", ")} FROM json_each(?)`,
  )
    .bind(JSON.stringify(rows))
    .run();
};

/** `length` macOS releases in each channel, the first of them critical. */
const seedReleases = async (projectId: string, length: number) => {
  const releases = CHANNELS.flatMap((channel, offset) =>
    range(length).map((index) => ({
      id: `${projectId}-${channel}-${index}`,
      channel,
      version: `1.0.${index}`,
      critical: index === 0 ? 1 : 0,
      createdAt: at(index * CHANNELS.length + offset),
    })),
  );
  await insertRows(
    "builds",
    releases.map((release) => ({
      id: release.id,
      project_id: projectId,
      platform: "macos",
      distribution: "developer-id",
      app_version: release.version,
      fingerprint_hash: `fp-${release.version}`,
      created_at: release.createdAt,
    })),
  );
  await insertRows(
    "build_artifacts",
    releases.map((release) => ({
      build_id: release.id,
      r2_key: `builds/${release.id}`,
      format: "zip",
      byte_size: 1,
      sha256: "aa",
    })),
  );
  await insertRows(
    "desktop_releases",
    releases.map((release) => ({
      id: `release-${release.id}`,
      project_id: projectId,
      build_id: release.id,
      channel: release.channel,
      critical: release.critical,
      sha512: "bb",
      blockmap: 1,
      created_at: release.createdAt,
    })),
  );
};

const ASSETS = 10;

/** `length` updates on one branch, each with the same assets. */
const seedUpdates = async (projectId: string, length: number) => {
  const branchId = `branch-${projectId}`;
  await insertRows("branches", [
    { id: branchId, project_id: projectId, name: "main", created_at: at(0) },
  ]);
  await insertRows(
    "updates",
    range(length).map((index) => ({
      id: `update-${projectId}-${index}`,
      branch_id: branchId,
      group_id: `group-${projectId}-${index}`,
      platform: "ios",
      runtime_version: "1.0.0",
      message: `Update ${index}`,
      created_at: at(index),
    })),
  );
  await insertRows(
    "update_assets",
    range(length).flatMap((index) =>
      range(ASSETS).map((asset) => ({
        update_id: `update-${projectId}-${index}`,
        asset_key: `asset-${asset}`,
        asset_hash: `hash-${suffix}-${asset}`,
      })),
    ),
  );
};

/** Runs a repository call and adds up the rows its statements read. */
const measured = async <Ret>(
  effect: Effect.Effect<Ret, unknown, BuildRepo | DesktopReleaseRepo | UpdateRepo>,
) => {
  const session = env.DB.withSession("first-primary");
  const read: number[] = [];
  const statements = new WeakMap<object, D1PreparedStatement>();
  const recorder = {
    prepare: (sql: string) => ({
      bind: (...parameters: unknown[]) => {
        const statement = session.prepare(sql).bind(...parameters);
        const recorded = {
          all: async () => {
            const result = await statement.all();
            read.push(result.meta.rows_read);
            return result;
          },
        };
        statements.set(recorded, statement);
        return recorded;
      },
    }),
    batch: async (batch: readonly object[]) => {
      const results = await session.batch(
        batch.flatMap((recorded) => statements.get(recorded) ?? []),
      );
      read.push(...results.map((result) => result.meta.rows_read));
      return results;
    },
  } as unknown as D1DatabaseSession;
  const result = await Effect.runPromise(
    provideCloudflareEnv(
      effect.pipe(
        Effect.provide(Layer.mergeAll(BuildRepoLive, DesktopReleaseRepoLive, UpdateRepoLive)),
      ),
      env,
      recorder,
    ),
  );
  return { result, rowsRead: read.reduce((sum, rows) => sum + rows, 0) };
};

beforeAll(async () => {
  await insertRows("organization", [
    { id: organizationId, name: "Rows Org", slug: organizationId, created_at: at(0) },
  ]);
  await insertRows(
    "projects",
    [short, long].map((id) => ({
      id,
      organization_id: organizationId,
      name: id,
      slug: id,
      created_at: at(0),
    })),
  );
  await insertRows(
    "assets",
    range(ASSETS).map((asset) => ({
      hash: `hash-${suffix}-${asset}`,
      content_type: "image/png",
      file_ext: "png",
      byte_size: 2 ** asset,
      r2_key: `assets/hash-${suffix}-${asset}`,
      created_at: at(0),
    })),
  );
  await seedReleases(short, SHORT);
  await seedReleases(long, LONG);
  await seedUpdates(long, LONG);
});

describe("rows read by an update check", () => {
  it("does not grow with the releases of a Sparkle feed", async () => {
    const feed = async (projectId: string) =>
      measured(
        DesktopReleaseRepo.use((repo) =>
          repo.listFeed({ projectId, platform: "macos", limit: FEED_LIMIT }),
        ),
      );
    const [few, many] = [await feed(short), await feed(long)];

    expect(many.result.map((entry) => entry.id)).toStrictEqual(
      range(FEED_LIMIT).flatMap((age) =>
        CHANNELS.toReversed().map((channel) => `release-${long}-${channel}-${LONG - 1 - age}`),
      ),
    );
    expect(few.result).toHaveLength(many.result.length);
    expect(many.rowsRead).toBe(few.rowsRead);
  });

  it("does not grow with the releases since a channel's last critical one", async () => {
    const critical = async (projectId: string) =>
      measured(
        DesktopReleaseRepo.use((repo) =>
          repo.listCritical({
            projectId,
            platform: "macos",
            channel: "latest",
            formats: ["zip"],
            limit: FEED_LIMIT,
          }),
        ),
      );
    const [few, many] = [await critical(short), await critical(long)];

    expect(many.result.map((entry) => entry.id)).toStrictEqual([`release-${long}-latest-0`]);
    expect(many.rowsRead).toBe(few.rowsRead);
  });

  it("does not grow with the releases around the version whose blockmap it needs", async () => {
    const blockmaps = async (projectId: string) =>
      measured(
        DesktopReleaseRepo.use((repo) =>
          repo.listBlockmapReleases({
            projectId,
            platform: "macos",
            format: "zip",
            appVersion: "1.0.1",
            limit: FEED_LIMIT,
          }),
        ),
      );
    const [few, many] = [await blockmaps(short), await blockmaps(long)];

    expect(many.result.map((entry) => entry.id)).toStrictEqual(
      CHANNELS.toReversed().map((channel) => `release-${long}-${channel}-1`),
    );
    expect(many.rowsRead).toBe(few.rowsRead);
  });
});

describe("rows read by the console and the CLI", () => {
  it("does not grow with the builds around a fingerprint", async () => {
    const builds = async (projectId: string) =>
      measured(
        BuildRepo.use((repo) =>
          repo.listByProjectAndFingerprint({ projectId, fingerprintHash: "fp-1.0.1", limit: 100 }),
        ),
      );
    const [few, many] = [await builds(short), await builds(long)];

    expect(many.result.map((build) => build.id)).toStrictEqual(
      CHANNELS.toReversed().map((channel) => `${long}-${channel}-1`),
    );
    expect(many.rowsRead).toBe(few.rowsRead);
  });

  it.each(["createdAt", "runtimeVersion"] as const)(
    "adds up the assets of the listed updates only, sorted by %s",
    async (sort) => {
      const limit = 10;
      const page = async (offset: number) =>
        measured(
          UpdateRepo.use((repo) =>
            repo.findByProject({ projectId: long, sort, order: "desc", limit, offset }),
          ),
        );
      const [first, last] = [await page(0), await page(LONG - limit)];

      // The ids sort as text where every runtime version is the same.
      const ids = range(LONG).map((index) => `update-${long}-${index}`);
      const newestFirst = sort === "createdAt" ? ids.toReversed() : ids.toSorted().toReversed();
      expect(first.result.items.map((item) => item.id)).toStrictEqual(newestFirst.slice(0, limit));
      expect(last.result.items.map((item) => item.id)).toStrictEqual(newestFirst.slice(-limit));
      expect(last.result.items.map((item) => item.totalAssetSize)).toStrictEqual(
        range(limit).map(() => 2 ** ASSETS - 1),
      );
      // A skipped update costs its index entry and its row, never its assets.
      expect(last.rowsRead - first.rowsRead).toBeLessThanOrEqual(2 * LONG);
    },
  );
});
