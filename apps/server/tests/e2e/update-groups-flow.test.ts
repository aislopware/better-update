import { env } from "cloudflare:workers";

import { branchIdOf, createOrg, seedUpdate } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, patch, post } = setupE2EWorker();

// Rows are seeded in D1 where a publish would refuse them now: groups mixed
// before that are still stored.
describe("Update groups and rollouts", () => {
  let org: Awaited<ReturnType<typeof createOrg>>;
  let projectId: string;
  let preview: string;
  let development: string;
  let production: string;

  beforeAll(async () => {
    org = await createOrg("update-groups");
    projectId = await org.createProject("update-groups-app");
    preview = await branchIdOf(projectId, "preview");
    development = await branchIdOf(projectId, "development");
    production = await branchIdOf(projectId, "production");
  });

  const updateIdsOf = async (groupId: string) => {
    const { results } = await env.DB.prepare(
      `SELECT "id" FROM "updates" WHERE "group_id" = ? ORDER BY "id"`,
    )
      .bind(groupId)
      .all<{ id: string }>();
    return results.map((row) => row.id);
  };

  const audited = async (action: string, resourceId: string) => {
    const { results } = await env.DB.prepare(
      `SELECT "project_id", "metadata" FROM "audit_logs" WHERE "action" = ? AND "resource_id" = ? ORDER BY "created_at", "id"`,
    )
      .bind(action, resourceId)
      .all<{ project_id: string; metadata: string | null }>();
    return results.map((row) => ({
      projectId: row.project_id,
      metadata: JSON.parse(row.metadata ?? "null") as unknown,
    }));
  };

  const cacheVersion = async (branchId: string) =>
    env.DB.prepare(`SELECT "cache_version" FROM "channels" WHERE "branch_id" = ?`)
      .bind(branchId)
      .first<number>("cache_version");

  const messageOf = async (response: Response) => {
    const { message } = await response.json<{ message: string }>();
    return message;
  };

  describe("a group with updates of two organizations", () => {
    const groupId = "group-two-orgs";
    const updateIds = ["two-orgs-foreign", "two-orgs-own"];
    let foreign: Awaited<ReturnType<typeof createOrg>>;

    beforeAll(async () => {
      foreign = await createOrg("update-groups-foreign");
      const foreignProject = await foreign.createProject("update-groups-foreign-app");
      await seedUpdate({ id: "two-orgs-own", branchId: preview, groupId });
      await seedUpdate({
        id: "two-orgs-foreign",
        branchId: await branchIdOf(foreignProject, "preview"),
        groupId,
        platform: "android",
        createdAt: "2026-01-02T00:00:00.000Z",
      });
    });

    it("is not read, copied or deleted by the owner of either", async () => {
      const statuses = await Promise.all(
        [org.owner, foreign.owner].map(async (headers) => {
          const read = await get(`/api/update-groups/${groupId}`, headers);
          const copied = await post(
            "/api/updates/republish",
            { sourceGroupId: groupId, destinationBranchId: development },
            headers,
          );
          const deleted = await del(`/api/updates/${groupId}`, headers);
          return [read.status, copied.status, deleted.status];
        }),
      );
      expect(statuses).toStrictEqual([
        [404, 404, 404],
        [404, 404, 404],
      ]);
      await expect(updateIdsOf(groupId)).resolves.toStrictEqual(updateIds);
    });
  });

  describe("a group with updates of two projects of one organization", () => {
    const groupId = "group-two-projects";

    beforeAll(async () => {
      const otherProject = await org.createProject("update-groups-other-app");
      // The oldest row is on the member's own project: a check of only the first
      // row's branch would let them through.
      await seedUpdate({ id: "two-projects-1", branchId: preview, groupId });
      await seedUpdate({
        id: "two-projects-2",
        branchId: await branchIdOf(otherProject, "preview"),
        groupId,
        platform: "android",
        createdAt: "2026-01-02T00:00:00.000Z",
      });
    });

    it("is not read, copied or deleted by a maintainer of only one", async () => {
      const maintainer = await org.join("maintainer", { role: "maintainer", projectId });
      const read = await get(`/api/update-groups/${groupId}`, maintainer);
      const copied = await post(
        "/api/updates/republish",
        { sourceGroupId: groupId, destinationBranchId: development },
        maintainer,
      );
      const deleted = await del(`/api/updates/${groupId}`, maintainer);
      expect([read.status, copied.status, deleted.status]).toStrictEqual([403, 403, 403]);
      await expect(updateIdsOf(groupId)).resolves.toStrictEqual([
        "two-projects-1",
        "two-projects-2",
      ]);
    });

    it("leaves that maintainer the groups of their own project", async () => {
      const maintainer = await org.join("own-maintainer", { role: "maintainer", projectId });
      const ownGroup = "group-one-project";
      await seedUpdate({ id: "one-project", branchId: preview, groupId: ownGroup });
      const read = await get(`/api/update-groups/${ownGroup}`, maintainer);
      expect(read.status).toBe(200);
      const deleted = await del(`/api/updates/${ownGroup}`, maintainer);
      expect(deleted.status).toBe(200);
    });
  });

  describe("a group on an open and on a protected branch", () => {
    const groupId = "group-two-branches";

    beforeAll(async () => {
      await seedUpdate({ id: "two-branches-preview", branchId: preview, groupId });
      await seedUpdate({
        id: "two-branches-production",
        branchId: production,
        groupId,
        platform: "android",
      });
    });

    it("cannot be republished as a whole", async () => {
      const response = await post(
        "/api/updates/republish",
        { sourceGroupId: groupId, destinationBranchId: development },
        org.owner,
      );
      expect(response.status).toBe(400);
      await expect(messageOf(response)).resolves.toContain("spans several branches");
    });

    it("rotates the manifests of both branches when it is deleted", async () => {
      const before = [await cacheVersion(preview), await cacheVersion(production)];
      const deleted = await del(`/api/updates/${groupId}`, org.owner);
      expect(deleted.status).toBe(200);
      const after = [await cacheVersion(preview), await cacheVersion(production)];
      expect(after).toStrictEqual(before.map((version) => (version ?? 0) + 1));
    });
  });

  it("does not republish onto a branch of another project, or tell of another organization's", async () => {
    const sourceUpdateId = "republish-elsewhere";
    await seedUpdate({ id: sourceUpdateId, branchId: preview, groupId: sourceUpdateId });
    const foreign = await createOrg("republish-foreign");
    const destinations = [
      await branchIdOf(await org.createProject("republish-other-app"), "preview"),
      await branchIdOf(await foreign.createProject("republish-foreign-app"), "preview"),
      "no-such-branch",
    ];
    const answers = await Promise.all(
      destinations.map(async (destinationBranchId) => {
        const response = await post(
          "/api/updates/republish",
          { sourceUpdateId, destinationBranchId },
          org.owner,
        );
        return [response.status, await messageOf(response)];
      }),
    );
    expect(answers).toStrictEqual([
      [400, "Source and destination must belong to the same project"],
      [404, "Branch not found"],
      [404, "Branch not found"],
    ]);
  });

  it("does not republish a group with two updates for the same devices", async () => {
    const groupId = "group-duplicate";
    await seedUpdate({ id: "duplicate-1", branchId: preview, groupId });
    await seedUpdate({ id: "duplicate-2", branchId: preview, groupId });
    const response = await post(
      "/api/updates/republish",
      { sourceGroupId: groupId, destinationBranchId: development },
      org.owner,
    );
    expect(response.status).toBe(400);
    await expect(messageOf(response)).resolves.toContain("several updates for one platform");
  });

  it("deletes a group although its stored files cannot be cleaned up", async () => {
    const groupId = "group-cleanup-fails";
    await seedUpdate({ id: "cleanup-fails", branchId: preview, groupId });
    const before = await cacheVersion(preview);
    await env.DB.prepare(
      `CREATE TRIGGER "cleanup_fails" BEFORE DELETE ON "assets" BEGIN SELECT RAISE(ABORT, 'unavailable'); END`,
    ).run();

    const response = await del(`/api/updates/${groupId}`, org.owner);
    await env.DB.prepare(`DROP TRIGGER "cleanup_fails"`).run();

    expect(response.status).toBe(200);
    await expect(updateIdsOf(groupId)).resolves.toStrictEqual([]);
    await expect(cacheVersion(preview)).resolves.toBe((before ?? 0) + 1);
    await expect(audited("update.delete", groupId)).resolves.toHaveLength(1);
  });

  describe("publishing into an existing group", () => {
    const publish = async (update: object) =>
      post(
        "/api/updates",
        {
          projectId,
          branch: "preview",
          runtimeVersion: "5.0.0",
          platform: "ios",
          message: "publish",
          groupId: "group-reused",
          metadata: {},
          assets: [{ hash: "asset-reused-source", key: "bundle", isLaunch: true }],
          ...update,
        },
        org.owner,
      );

    beforeAll(async () => {
      // Only its asset is needed, by the publishes below.
      await seedUpdate({ id: "reused-source", branchId: development });
      await env.ASSETS_BUCKET.put("assets/asset-reused-source", "x");
      const first = await publish({});
      expect(first.status).toBe(201);
    });

    it("adds the other platform", async () => {
      const second = await publish({ platform: "android" });
      expect(second.status).toBe(201);
    });

    it("refuses a second update for the same platform and runtime version", async () => {
      const response = await publish({});
      expect(response.status).toBe(409);
      await expect(messageOf(response)).resolves.toContain(
        'it holds ios and runtime version 5.0.0 of update group "group-reused"',
      );
    });

    it("refuses another branch", async () => {
      const response = await publish({ branch: "development", runtimeVersion: "6.0.0" });
      expect(response.status).toBe(409);
      await expect(messageOf(response)).resolves.toContain("belongs to another branch");
    });
  });

  describe("rollouts below the newest update", () => {
    const edit = async (id: string, percentage: number) =>
      patch(`/api/updates/${id}/rollout`, { percentage }, org.owner);

    it("answers 409 for an update that a newer one has replaced", async () => {
      await seedUpdate({ id: "replaced-1", branchId: preview, runtimeVersion: "7.0.0" });
      await seedUpdate({
        id: "replaced-2",
        branchId: preview,
        runtimeVersion: "7.0.0",
        rolloutPercentage: 10,
        createdAt: "2026-01-02T00:00:00.000Z",
      });
      const before = await cacheVersion(preview);

      const responses = [
        await edit("replaced-1", 50),
        await post("/api/updates/replaced-1/rollout/complete", {}, org.owner),
        await post("/api/updates/replaced-1/rollout/revert", {}, org.owner),
      ];

      expect(responses.map((response) => response.status)).toStrictEqual([409, 409, 409]);
      const messages = await Promise.all(responses.map(messageOf));
      for (const message of messages) {
        expect(message).toContain("replaced-1 (ios)");
        expect(message).toContain("Revert replaced-2 first");
      }
      await expect(cacheVersion(preview)).resolves.toBe(before);
      await expect(audited("update.rollout", "replaced-1")).resolves.toStrictEqual([]);
    });

    it("records each change of the newest update", async () => {
      const partial = await edit("replaced-2", 60);
      expect(partial.status).toBe(200);
      const reverted = await post("/api/updates/replaced-2/rollout/revert", {}, org.owner);
      expect(reverted.status).toBe(200);

      await expect(audited("update.rollout", "replaced-2")).resolves.toStrictEqual([
        { projectId, metadata: { from: 10, to: 60 } },
        { projectId, metadata: { from: 60, to: 0 } },
      ]);
    });
  });

  it("records pausing a channel and each step of its rollout", async () => {
    const created = await post(
      "/api/channels",
      { projectId, name: "audited", branchId: preview },
      org.owner,
    );
    const { id } = await created.json();
    const responses = [
      await post(`/api/channels/${id}/pause`, {}, org.owner),
      await post(`/api/channels/${id}/resume`, {}, org.owner),
      await post(
        `/api/channels/${id}/rollout`,
        { newBranchId: development, percentage: 10 },
        org.owner,
      ),
      await patch(`/api/channels/${id}/rollout`, { percentage: 50 }, org.owner),
      await post(`/api/channels/${id}/rollout/complete`, {}, org.owner),
    ];
    expect(responses.map((response) => response.status)).toStrictEqual([200, 200, 200, 200, 200]);

    const { results } = await env.DB.prepare(
      `SELECT "action" FROM "audit_logs" WHERE "resource_id" = ? AND "project_id" = ?`,
    )
      .bind(id, projectId)
      .all<{ action: string }>();
    expect(results.map((row) => row.action).toSorted()).toStrictEqual([
      "channel.create",
      "channel.pause",
      "channel.resume",
      "channel.rollout_complete",
      "channel.rollout_create",
      "channel.rollout_update",
    ]);
  });

  it("filters updates and builds by fingerprint", async () => {
    await seedUpdate({ id: "fingerprinted", branchId: preview, runtimeVersion: "8.0.0" });
    await env.DB.prepare(
      `UPDATE "updates" SET "fingerprint_hash" = 'fp-flow' WHERE "id" = 'fingerprinted'`,
    ).run();
    const updates = await get(
      `/api/updates?projectId=${projectId}&fingerprintHash=fp-flow`,
      org.owner,
    );
    const { items } = await updates.json();
    expect(items.map((item: { id: string }) => item.id)).toStrictEqual(["fingerprinted"]);
    const builds = await get(
      `/api/builds?projectId=${projectId}&fingerprintHash=fp-flow`,
      org.owner,
    );
    await expect(builds.json()).resolves.toMatchObject({ items: [], total: 0 });
  });
});
