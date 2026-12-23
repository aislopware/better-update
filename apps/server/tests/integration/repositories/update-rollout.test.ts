import { env } from "cloudflare:workers";

import { UpdateRepo, UpdateRepoLive } from "../../../src/repositories/updates";
import { runWithLayerAndEnv } from "../../helpers/runtime";

// Which updates may change their rollout: the manifest route falls back past
// reverted rows, so "newest" and "what devices receive" are not the same.

const suffix = crypto.randomUUID().slice(0, 8);
const projectId = `proj-rollout-${suffix}`;

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Org', ?, '2026-01-01')`,
    ).bind(`org-rollout-${suffix}`, `rollout-org-${suffix}`),
    env.DB.prepare(
      `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Project', ?, '2026-01-01T00:00:00.000Z')`,
    ).bind(projectId, `org-rollout-${suffix}`, `rollout-app-${suffix}`),
  ]);
});

/** A branch served by one channel, with updates listed from oldest to newest. */
const seed = async (
  updates: Record<string, { rollout: number; platform?: "ios" | "android"; embedded?: boolean }>,
) => {
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z')`,
    ).bind(id, projectId, id),
    env.DB.prepare(
      `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "created_at") VALUES (?, ?, ?, ?, '2026-01-01T00:00:00.000Z')`,
    ).bind(id, projectId, id, id),
    ...Object.entries(updates).map(([name, update], index) =>
      env.DB.prepare(
        `INSERT INTO "updates" ("id", "branch_id", "group_id", "platform", "runtime_version", "rollout_percentage", "is_embedded", "message", "created_at") VALUES (?, ?, ?, ?, '1.0.0', ?, ?, 'update', ?)`,
      ).bind(
        `${name}-${id}`,
        id,
        `group-${id}`,
        update.platform ?? "ios",
        update.rollout,
        update.embedded === true ? 1 : 0,
        `2026-01-0${index + 1}T00:00:00.000Z`,
      ),
    ),
  ]);

  const edit = async (name: string, percentage: number) => {
    const result = await runWithLayerAndEnv(
      UpdateRepo.use((repo) =>
        repo.updateRollout({ id: `${name}-${id}`, branchId: id, percentage }),
      ),
      UpdateRepoLive,
      env,
    );
    return result.updated;
  };
  const rollouts = async () => {
    const { results } = await env.DB.prepare(
      `SELECT "id", "rollout_percentage" AS "rollout" FROM "updates" WHERE "branch_id" = ?`,
    )
      .bind(id)
      .all<{ id: string; rollout: number }>();
    return Object.fromEntries(results.map((row) => [row.id.replace(`-${id}`, ""), row.rollout]));
  };
  const cacheVersion = async () =>
    env.DB.prepare(`SELECT "cache_version" FROM "channels" WHERE "id" = ?`)
      .bind(id)
      .first<number>("cache_version");
  return { cacheVersion, edit, rollouts };
};

describe("UpdateRepo.updateRollout", () => {
  it.each([0, 40, 100])(
    "refuses %i%% for an old update under a running rollout, and rotates nothing",
    async (percentage) => {
      const branch = await seed({ first: { rollout: 100 }, second: { rollout: 10 } });
      const before = await branch.cacheVersion();

      await expect(branch.edit("first", percentage)).resolves.toBe(false);

      await expect(branch.rollouts()).resolves.toStrictEqual({ first: 100, second: 10 });
      await expect(branch.cacheVersion()).resolves.toBe(before);
    },
  );

  it("still stops the live update after a newer one was reverted", async () => {
    const branch = await seed({
      first: { rollout: 100 },
      second: { rollout: 100 },
      third: { rollout: 0 },
    });
    const before = await branch.cacheVersion();

    await expect(branch.edit("second", 50)).resolves.toBe(false);
    await expect(branch.edit("second", 0)).resolves.toBe(true);

    await expect(branch.rollouts()).resolves.toStrictEqual({ first: 100, second: 0, third: 0 });
    await expect(branch.cacheVersion()).resolves.toBe((before ?? 0) + 1);
  });

  it("reverts the newest update at 100%, and lets it start again", async () => {
    const branch = await seed({ first: { rollout: 100 }, second: { rollout: 100 } });
    await expect(branch.edit("second", 0)).resolves.toBe(true);
    await expect(branch.edit("second", 25)).resolves.toBe(true);
    await expect(branch.rollouts()).resolves.toStrictEqual({ first: 100, second: 25 });
  });

  it("decides per platform when only one of a group was replaced", async () => {
    const branch = await seed({
      groupIos: { rollout: 100 },
      groupAndroid: { rollout: 100, platform: "android" },
      nextIos: { rollout: 100 },
    });
    await expect(branch.edit("groupIos", 0)).resolves.toBe(false);
    await expect(branch.edit("groupAndroid", 0)).resolves.toBe(true);
    await expect(branch.rollouts()).resolves.toStrictEqual({
      groupIos: 100,
      groupAndroid: 0,
      nextIos: 100,
    });
  });

  it("ignores embedded baselines, which have no rollout themselves", async () => {
    const branch = await seed({
      published: { rollout: 100 },
      baseline: { rollout: 100, embedded: true },
    });
    await expect(branch.edit("published", 50)).resolves.toBe(true);
    await expect(branch.edit("baseline", 50)).resolves.toBe(false);
  });
});
