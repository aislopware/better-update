import { env } from "cloudflare:workers";
import { Layer } from "effect";

import type { Effect } from "effect";

import { ActivityRepo, ActivityRepoLive } from "../../../src/repositories/activity";
import { BranchRepo, BranchRepoLive } from "../../../src/repositories/branches";
import { BuildRepo, BuildRepoLive } from "../../../src/repositories/builds";
import { CompatibilityRepo, CompatibilityRepoLive } from "../../../src/repositories/compatibility";
import { ProjectRepo, ProjectRepoLive } from "../../../src/repositories/projects";
import { RuntimeRepo, RuntimeRepoLive } from "../../../src/repositories/runtimes";
import { runWithLayerAndEnv } from "../../helpers/runtime";

// An embedded baseline is an `updates` row that registers a patch base; no
// device is ever served one. Every count and summary of published updates has to
// skip the current one (`is_embedded` 1) and the ones it replaced (2), both of
// which sit at 100% rollout.

const ORG = "org-baselines";
const PROJECT = "proj-baselines";
const BRANCH = "branch-baselines";
const CHANNEL = "channel-baselines";
const PUBLISHED_AT = "2024-01-03T00:00:00Z";

const reposLayer = Layer.mergeAll(
  ActivityRepoLive,
  BranchRepoLive,
  BuildRepoLive,
  CompatibilityRepoLive,
  ProjectRepoLive,
  RuntimeRepoLive,
);

const run = async <Ret, Err>(
  effect: Effect.Effect<Ret, Err, Layer.Success<typeof reposLayer>>,
): Promise<Ret> => runWithLayerAndEnv(effect, reposLayer, env);

const seedUpdate = (params: {
  readonly id: string;
  readonly runtimeVersion: string;
  readonly createdAt: string;
  readonly rollout?: number;
  readonly embedded?: 0 | 1 | 2;
}) =>
  env.DB.prepare(
    `INSERT INTO "updates" ("id", "branch_id", "group_id", "message", "platform", "runtime_version", "rollout_percentage", "is_embedded", "created_at") VALUES (?, ?, ?, ?, 'ios', ?, ?, ?, ?)`,
  ).bind(
    params.id,
    BRANCH,
    `group-${params.id}`,
    `message ${params.id}`,
    params.runtimeVersion,
    params.rollout ?? 100,
    params.embedded ?? 0,
    params.createdAt,
  );

const seedBuild = (id: string, runtimeVersion: string) =>
  env.DB.prepare(
    `INSERT INTO "builds" ("id", "project_id", "platform", "distribution", "runtime_version", "created_at") VALUES (?, ?, 'ios', 'app-store', ?, '2024-01-01T00:00:00Z')`,
  ).bind(id, PROJECT, runtimeVersion);

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Baselines', ?, '2024-01-01')`,
    ).bind(ORG, ORG),
    env.DB.prepare(
      `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Baselines', ?, '2024-01-01T00:00:00Z')`,
    ).bind(PROJECT, ORG, PROJECT),
    env.DB.prepare(
      `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, 'main', '2024-01-01T00:00:00Z')`,
    ).bind(BRANCH, PROJECT),
    env.DB.prepare(
      `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "created_at") VALUES (?, ?, 'production', ?, '2024-01-01T00:00:00Z')`,
    ).bind(CHANNEL, PROJECT, BRANCH),
    seedBuild("build-baseline-served", "1.0.0"),
    seedBuild("build-baseline-only", "2.0.0"),
    // 1.0.0: a full release, a reverted one, two partial ones, then baselines on
    // top. The oldest row sits below the full release, so nothing serves it.
    seedUpdate({ id: "u-shielded", runtimeVersion: "1.0.0", createdAt: "2024-01-02T01:00:00Z" }),
    seedUpdate({ id: "u-stable", runtimeVersion: "1.0.0", createdAt: "2024-01-02T02:00:00Z" }),
    seedUpdate({
      id: "u-canary",
      runtimeVersion: "1.0.0",
      createdAt: "2024-01-02T03:00:00Z",
      rollout: 50,
    }),
    seedUpdate({
      id: "u-reverted",
      runtimeVersion: "1.0.0",
      createdAt: "2024-01-02T04:00:00Z",
      rollout: 0,
    }),
    seedUpdate({
      id: "u-latest",
      runtimeVersion: "1.0.0",
      createdAt: PUBLISHED_AT,
      rollout: 10,
    }),
    seedUpdate({
      id: "e-retired",
      runtimeVersion: "1.0.0",
      createdAt: "2024-01-04T00:00:00Z",
      embedded: 2,
    }),
    seedUpdate({
      id: "e-current",
      runtimeVersion: "1.0.0",
      createdAt: "2024-01-05T00:00:00Z",
      embedded: 1,
    }),
    // Baselines alone: 2.0.0 has a build, 3.0.0 has none.
    seedUpdate({
      id: "e-built",
      runtimeVersion: "2.0.0",
      createdAt: "2024-01-05T00:00:00Z",
      embedded: 1,
    }),
    seedUpdate({
      id: "e-unbuilt",
      runtimeVersion: "3.0.0",
      createdAt: "2024-01-05T00:00:00Z",
      embedded: 1,
    }),
    seedUpdate({
      id: "e-unbuilt-retired",
      runtimeVersion: "3.0.0",
      createdAt: "2024-01-04T00:00:00Z",
      embedded: 2,
    }),
  ]);
});

describe("published-update counts beside embedded baselines", () => {
  it("compatibility matrix summarises only what the channel can serve", async () => {
    const matrix = await run(
      CompatibilityRepo.use((repo) => repo.getBuildMatrix({ projectId: PROJECT })),
    );

    expect(matrix.channelStatusByKey).toStrictEqual({
      "ios:1.0.0": [
        {
          channelId: CHANNEL,
          // u-latest, u-canary and u-stable: not the reverted one, nor the one
          // the full release shields.
          updateCount: 3,
          latestUpdateId: "u-latest",
          latestUpdateMessage: "message u-latest",
          latestUpdateCreatedAt: PUBLISHED_AT,
        },
      ],
      "ios:2.0.0": [
        {
          channelId: CHANNEL,
          updateCount: 0,
          latestUpdateId: null,
          latestUpdateMessage: null,
          latestUpdateCreatedAt: null,
        },
      ],
    });
    expect(matrix.missingRuntimeVersions).toStrictEqual([]);
  });

  it("compatible builds agree with the matrix", async () => {
    const result = await run(
      BuildRepo.use((repo) =>
        repo.listCompatibleWithBranches({
          projectId: PROJECT,
          branchIds: [BRANCH],
          limit: 10,
          offset: 0,
        }),
      ),
    );

    expect(result.total).toBe(1);
    expect(result.items.map((build) => build.id)).toStrictEqual(["build-baseline-served"]);
  });

  it("runtimes, branches and projects count published updates", async () => {
    const runtimes = await run(
      RuntimeRepo.use((repo) => repo.findByProject({ projectId: PROJECT, limit: 10, offset: 0 })),
    );
    expect(
      runtimes.items.map(({ version, updatesCount, latestActivity }) => ({
        version,
        updatesCount,
        latestActivity,
      })),
    ).toStrictEqual([
      { version: "1.0.0", updatesCount: 5, latestActivity: PUBLISHED_AT },
      { version: "2.0.0", updatesCount: 0, latestActivity: "2024-01-01T00:00:00Z" },
    ]);

    await expect(
      run(BranchRepo.use((repo) => repo.findByIdWithStats({ id: BRANCH }))),
    ).resolves.toMatchObject({ updateCount: 5, latestUpdateAt: PUBLISHED_AT });
    await expect(
      run(ProjectRepo.use((repo) => repo.findByIdWithStats({ id: PROJECT }))),
    ).resolves.toMatchObject({ updateCount: 5 });
  });

  it("activity counts published updates", async () => {
    const scope = { organizationId: ORG, since: "2024-01-02T00:00:00Z" };

    await expect(
      run(ActivityRepo.use((repo) => repo.getDailyCounts(scope))),
    ).resolves.toStrictEqual([
      { date: "2024-01-02", updates: 4, builds: 0 },
      { date: "2024-01-03", updates: 1, builds: 0 },
    ]);
    await expect(
      run(ActivityRepo.use((repo) => repo.getDailyCountsByProject(scope))),
    ).resolves.toStrictEqual([
      { projectId: PROJECT, date: "2024-01-02", updates: 4, builds: 0 },
      { projectId: PROJECT, date: "2024-01-03", updates: 1, builds: 0 },
    ]);
  });
});
