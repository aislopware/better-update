import { env } from "cloudflare:workers";

import { callWith, interleave } from "../helpers/binding-faults";
import { branchIdOf, createOrg, seedUpdate } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, patch, post } = setupE2EWorker();

const INSERT_UPDATE = 'insert into "updates"';

// Two people, or a person and a script, act on the same branch at once.
describe("publishing while something else changes", () => {
  let auth: { cookie: string };
  let projectId: string;
  let preview: string;

  beforeAll(async () => {
    const org = await createOrg("publish-races");
    auth = org.owner;
    projectId = await org.createProject("publish-races-app");
    preview = await branchIdOf(projectId, "preview");
    // Only its asset is needed, by the publishes below.
    await seedUpdate({ id: "races-bundle", branchId: preview, runtimeVersion: "0.0.1" });
  });

  const messageOf = async (response: Response) => {
    const { message } = await response.json<{ message: string }>();
    return message;
  };

  const publish = async (update: object = {}) =>
    post(
      "/api/updates",
      {
        projectId,
        branch: "preview",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "publish",
        groupId: crypto.randomUUID(),
        metadata: {},
        assets: [{ hash: "asset-races-bundle", key: "bundle", isLaunch: true }],
        ...update,
      },
      auth,
    );

  const createBranch = async (name: string) => {
    const response = await post("/api/branches", { projectId, name }, auth);
    expect(response.status).toBe(201);
    const { id } = await response.json<{ id: string }>();
    return id;
  };

  const rolloutsOf = async (branchId: string, runtimeVersion: string) => {
    const { results } = await env.DB.prepare(
      `SELECT "rollout_percentage" AS "percentage" FROM "updates" WHERE "branch_id" = ? AND "runtime_version" = ? ORDER BY "created_at" DESC, "id" DESC`,
    )
      .bind(branchId, runtimeVersion)
      .all<{ percentage: number }>();
    return results.map((row) => row.percentage);
  };

  it("refuses to promote an update that is deleted before its assets are read", async () => {
    await seedUpdate({ id: "races-source", branchId: preview, runtimeVersion: "2.0.0" });
    const destination = await createBranch("races-destination");

    const [promote, deletion] = await interleave(
      callWith('select "update_assets"."asset_key"'),
      async () =>
        post(
          "/api/updates/republish",
          { sourceUpdateId: "races-source", destinationBranchId: destination },
          auth,
        ),
      async () => del("/api/updates/group-races-source", auth),
    );

    expect(deletion.status).toBe(200);
    expect(promote.status).toBe(404);
    await expect(rolloutsOf(destination, "2.0.0")).resolves.toStrictEqual([]);
  });

  describe("an update whose rollout becomes partial before the next one is stored", () => {
    const partial = async (id: string) =>
      patch(`/api/updates/${id}/rollout`, { percentage: 50 }, auth);

    it("refuses a publish", async () => {
      await seedUpdate({ id: "races-live-1", branchId: preview, runtimeVersion: "3.0.0" });
      const [published, edited] = await interleave(
        callWith(INSERT_UPDATE),
        async () => publish({ runtimeVersion: "3.0.0", rolloutPercentage: 10 }),
        async () => partial("races-live-1"),
      );

      expect(edited.status).toBe(200);
      expect(published.status).toBe(409);
      await expect(messageOf(published)).resolves.toContain("per-update rollout is active");
      await expect(rolloutsOf(preview, "3.0.0")).resolves.toStrictEqual([50]);
    });

    it("refuses a promote", async () => {
      await seedUpdate({ id: "races-live-2", branchId: preview, runtimeVersion: "4.0.0" });
      const source = await createBranch("races-promoted");
      await seedUpdate({ id: "races-promoted", branchId: source, runtimeVersion: "4.0.0" });
      const [promoted, edited] = await interleave(
        callWith(INSERT_UPDATE),
        async () =>
          post(
            "/api/updates/republish",
            { sourceUpdateId: "races-promoted", destinationBranchId: preview },
            auth,
          ),
        async () => partial("races-live-2"),
      );

      expect(edited.status).toBe(200);
      expect(promoted.status).toBe(409);
      await expect(messageOf(promoted)).resolves.toContain("per-update rollout is active");
      await expect(rolloutsOf(preview, "4.0.0")).resolves.toStrictEqual([50]);
    });
  });

  it("answers 409 when the branch is deleted before its channel is created", async () => {
    const branchId = await createBranch("races-no-channel");
    const [published, deleted] = await interleave(
      callWith('insert into "channels"'),
      async () => publish({ branch: "races-no-channel" }),
      async () => del(`/api/branches/${branchId}`, auth),
    );
    expect(deleted.status).toBe(200);
    expect(published.status).toBe(409);
  });

  it("answers 404 for a channel whose branch is deleted before it is stored", async () => {
    const branchId = await createBranch("races-channel-branch");
    const [created, deleted] = await interleave(
      callWith('insert into "channels"'),
      async () => post("/api/channels", { projectId, name: "races-channel", branchId }, auth),
      async () => del(`/api/branches/${branchId}`, auth),
    );
    expect(deleted.status).toBe(200);
    expect(created.status).toBe(404);
  });

  it("answers 404 for a robot whose project is deleted before it is stored", async () => {
    const project = await post("/api/projects", { name: "Short", slug: "races-short" }, auth);
    const { id } = await project.json<{ id: string }>();
    const [created, deleted] = await interleave(
      callWith('insert into "robot_account"'),
      async () =>
        post(
          "/api/robot-accounts",
          {
            name: "ci",
            projectId: id,
            role: "developer",
            publicKey: "age1example",
            fingerprint: "SHA256:example",
          },
          auth,
        ),
      async () => del(`/api/projects/${id}`, auth),
    );
    expect(deleted.status).toBe(200);
    expect(created.status).toBe(404);
  });

  describe("a refused publish", () => {
    const channelNames = async () => {
      const response = await get(`/api/channels?projectId=${projectId}&limit=100`, auth);
      const { items } = await response.json<{ items: { name: string }[] }>();
      return items.map((channel) => channel.name);
    };
    const branchNames = async () => {
      const response = await get(`/api/branches?projectId=${projectId}&limit=100`, auth);
      const { items } = await response.json<{ items: { name: string }[] }>();
      return items.map((branch) => branch.name);
    };

    beforeAll(async () => {
      const taken = await publish({ runtimeVersion: "5.0.0", groupId: "races-taken" });
      expect(taken.status).toBe(201);
    });

    it("creates neither a branch nor a channel when the group is taken", async () => {
      const response = await publish({ branch: "races-unborn", groupId: "races-taken" });
      expect(response.status).toBe(409);
      await expect(branchNames()).resolves.not.toContain("races-unborn");
      await expect(channelNames()).resolves.not.toContain("races-unborn");
    });

    it("creates no channel for an existing branch when the group is taken", async () => {
      await createBranch("races-quiet");
      const response = await publish({ branch: "races-quiet", groupId: "races-taken" });
      expect(response.status).toBe(409);
      await expect(channelNames()).resolves.not.toContain("races-quiet");
    });

    it("creates no channel for an existing branch during a rollout", async () => {
      const branchId = await createBranch("races-rolling");
      await seedUpdate({ id: "races-rolling", branchId, rolloutPercentage: 10 });
      const response = await publish({ branch: "races-rolling" });
      expect(response.status).toBe(409);
      await expect(messageOf(response)).resolves.toContain("per-update rollout is active");
      await expect(channelNames()).resolves.not.toContain("races-rolling");
    });
  });

  // The CLI sends a publish again when it lost the first answer.
  it("says that a repeated publish is already live, and which update it is", async () => {
    const update = { runtimeVersion: "6.0.0", groupId: "races-repeated" };
    const first = await publish(update);
    const { id } = await first.json<{ id: string }>();
    const second = await publish(update);
    expect(second.status).toBe(409);
    const message = await messageOf(second);
    expect(message).toContain(`Update ${id}`);
    expect(message).toContain("already live on this branch");
    expect(message).toContain("nothing left to do");
  });
});
