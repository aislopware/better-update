import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Effect } from "effect";

import worker from "../../src";
import {
  DesktopBuildDeltaRepo,
  DesktopBuildDeltaRepoLive,
} from "../../src/repositories/desktop-build-deltas";
import {
  DesktopReleaseRepo,
  DesktopReleaseRepoLive,
} from "../../src/repositories/desktop-releases";
import { incomingRequest } from "../helpers/incoming-request";
import { runWithLayerAndEnv } from "../helpers/runtime";

// A feed reads a window of the newest releases. These suites fill it: what a
// client still needs (its channel's release, the critical minimum, the deltas
// of every listed build) must not fall out of it.

const FEED_LIMIT = 25;
const suffix = crypto.randomUUID().slice(0, 8);
const organizationId = `org-feed-${suffix}`;

const day = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString();

interface SeedRelease {
  readonly projectId: string;
  readonly platform: "macos" | "linux";
  readonly format: "zip" | "appimage";
  readonly channel: string;
  readonly version: string;
  /** Days after the first release. */
  readonly at: number;
  readonly critical?: boolean;
  readonly rollout?: number;
  readonly halted?: boolean;
}

const buildIdOf = (release: SeedRelease) =>
  `${release.projectId}-${release.channel}-${release.version}`;

const seedReleases = async (releases: readonly SeedRelease[]) => {
  await env.DB.batch(
    releases.flatMap((release) => {
      const id = buildIdOf(release);
      return [
        env.DB.prepare(
          `INSERT INTO "builds" ("id", "project_id", "platform", "distribution", "app_version", "metadata_json", "created_at") VALUES (?, ?, ?, ?, ?, '{}', ?)`,
        ).bind(
          id,
          release.projectId,
          release.platform,
          release.platform === "macos" ? "developer-id" : "direct",
          release.version,
          day(release.at),
        ),
        env.DB.prepare(
          `INSERT INTO "build_artifacts" ("build_id", "r2_key", "format", "byte_size", "sha256", "created_at") VALUES (?, ?, ?, 1, 'aa', ?)`,
        ).bind(id, `builds/${id}`, release.format, day(release.at)),
        env.DB.prepare(
          `INSERT INTO "desktop_releases" ("id", "project_id", "build_id", "channel", "critical", "rollout_percentage", "halted", "sha512", "created_at", "updated_at") VALUES (?, ?, ?, ?, ?, ?, ?, 'bb', ?, ?)`,
        ).bind(
          `release-${id}`,
          release.projectId,
          id,
          release.channel,
          release.critical ? 1 : 0,
          release.rollout ?? 100,
          release.halted ? 1 : 0,
          day(release.at),
          day(release.at),
        ),
      ];
    }),
  );
};

const seedProject = async (name: string) => {
  const id = `proj-${name}-${suffix}`;
  await env.DB.prepare(
    `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Feed Project', ?, ?)`,
  )
    .bind(id, organizationId, id, day(0))
    .run();
  return id;
};

const feedText = async (path: string) => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(incomingRequest(`http://localhost${path}`), env, ctx);
  await waitOnExecutionContext(ctx);
  expect(response.status).toBe(200);
  return response.text();
};

beforeAll(async () => {
  await env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Feed Org', ?, ?)`,
  )
    .bind(organizationId, organizationId, day(0))
    .run();
});

describe("macOS appcast with a busy channel", () => {
  const channels = ["nightly", "beta", "canary", "edge"];

  it("keeps every channel's newest releases, with their deltas", async () => {
    const projectId = await seedProject("mac");
    const mac = { projectId, platform: "macos", format: "zip" } as const;
    const stable = { ...mac, channel: "latest", version: "2.0.0", at: 0 };
    const busy = channels.flatMap((channel, offset) =>
      Array.from({ length: FEED_LIMIT + 1 }, (_, index) => ({
        ...mac,
        channel,
        version: `3.0.${String(index)}`,
        at: 1 + index + offset * 100,
      })),
    );
    await seedReleases([
      stable,
      { ...mac, channel: "latest", version: "2.1.0", at: 9, halted: true },
    ]);
    await seedReleases(busy);
    // One delta for every listed build: more builds than one statement can bind.
    await env.DB.batch(
      [stable, ...busy].map((release) =>
        env.DB.prepare(
          `INSERT INTO "desktop_build_deltas" ("id", "build_id", "delta_from", "r2_key", "byte_size", "sha256", "ed_signature") VALUES (?, ?, '100', ?, 1, 'aa', 'sig')`,
        ).bind(
          `delta-${buildIdOf(release)}`,
          buildIdOf(release),
          `builds/${buildIdOf(release)}.delta`,
        ),
      ),
    );

    const entries = await runWithLayerAndEnv(
      Effect.gen(function* () {
        const repo = yield* DesktopReleaseRepo;
        return yield* repo.listFeed({ projectId, platform: "macos", limit: FEED_LIMIT });
      }),
      DesktopReleaseRepoLive,
      env,
    );
    const perChannel = Map.groupBy(entries, (entry) => entry.channel);
    expect([...perChannel].map(([channel, items]) => [channel, items.length])).toStrictEqual([
      ["edge", FEED_LIMIT],
      ["canary", FEED_LIMIT],
      ["beta", FEED_LIMIT],
      ["nightly", FEED_LIMIT],
      ["latest", 1],
    ]);
    // Newest first, and each channel dropped its oldest.
    expect(entries.map((entry) => entry.createdAt)).toStrictEqual(
      entries
        .map((entry) => entry.createdAt)
        .toSorted()
        .toReversed(),
    );
    expect(perChannel.get("nightly")?.map((entry) => entry.appVersion)).not.toContain("3.0.0");

    const deltas = await runWithLayerAndEnv(
      Effect.gen(function* () {
        const repo = yield* DesktopBuildDeltaRepo;
        return yield* repo.listByBuilds({ buildIds: entries.map((entry) => entry.buildId) });
      }),
      DesktopBuildDeltaRepoLive,
      env,
    );
    expect(deltas).toHaveLength(entries.length);

    const xml = await feedText(`/feeds/${projectId}/macos/appcast.xml`);
    expect(xml).toContain("<sparkle:shortVersionString>2.0.0</sparkle:shortVersionString>");
    expect(xml.match(/<sparkle:deltas>/gu)).toHaveLength(entries.length);
  });
});

describe("minimumSupportedVersion in an electron-updater file", () => {
  it("survives any number of later releases, and skips staged and halted criticals", async () => {
    const projectId = await seedProject("linux");
    const linux = { projectId, platform: "linux", format: "appimage", channel: "latest" } as const;
    await seedReleases([
      { ...linux, version: "1.4.0", at: 0, critical: true },
      { ...linux, version: "1.4.1", at: 1, critical: true, halted: true },
      { ...linux, version: "1.4.2", at: 2, critical: true, rollout: 10 },
      { ...linux, channel: "beta", version: "1.4.3", at: 3, critical: true },
      ...Array.from({ length: FEED_LIMIT + 5 }, (_, index) => ({
        ...linux,
        version: `1.5.${String(index)}`,
        at: 10 + index,
      })),
    ]);
    const yml = await feedText(`/feeds/${projectId}/linux/latest-linux.yml`);
    expect(yml).toContain(`version: "1.5.${String(FEED_LIMIT + 4)}"`);
    expect(yml).toContain('minimumSupportedVersion: "1.4.0"');
  });
});

describe("desktop release list", () => {
  it("counts and pages the same rows", async () => {
    const projectId = await seedProject("list");
    const mac = { projectId, platform: "macos", format: "zip" } as const;
    await seedReleases([
      { ...mac, channel: "latest", version: "1.0.0", at: 0 },
      { ...mac, channel: "latest", version: "1.1.0", at: 1 },
      { ...mac, channel: "beta", version: "1.2.0", at: 2 },
      { ...mac, platform: "linux", format: "appimage", channel: "latest", version: "1.3.0", at: 3 },
    ]);
    const page = await runWithLayerAndEnv(
      Effect.gen(function* () {
        const repo = yield* DesktopReleaseRepo;
        return yield* repo.listByProject({
          projectId,
          platform: "macos",
          channel: "latest",
          limit: 1,
          offset: 1,
        });
      }),
      DesktopReleaseRepoLive,
      env,
    );
    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.appVersion)).toStrictEqual(["1.0.0"]);
  });
});
