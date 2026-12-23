import { env } from "cloudflare:workers";

import { branchIdOf, createOrg, seedUpdate } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

import type { JsonResponse } from "../helpers/e2e-worker-pool";

const { get, patch, post } = setupE2EWorker();

type Headers = Record<string, string>;

// "production" is protected from the start. Its devices receive whichever branch
// the channel serves, so a developer must not reach one under another name.
describe("Branches served by a protected channel", () => {
  let org: Awaited<ReturnType<typeof createOrg>>;
  let developer: Headers;
  let maintainer: Headers;

  beforeAll(async () => {
    org = await createOrg("protected-branches");
    developer = await org.join("developer", { role: "developer" });
    maintainer = await org.join("maintainer", { role: "maintainer" });
  });

  const setup = async (slug: string) => {
    const projectId = await org.createProject(slug);
    const createBranch = async (name: string): Promise<string> => {
      const response = await post("/api/branches", { projectId, name }, org.owner);
      expect(response.status).toBe(201);
      const { id } = await response.json();
      return id;
    };
    const channels = await get(`/api/channels?projectId=${projectId}&limit=50`, org.owner);
    const { items } = await channels.json();
    const production: string = items.find(
      (channel: { name: string }) => channel.name === "production",
    ).id;
    const serve = async (branchId: string) => {
      const response = await patch(`/api/channels/${production}`, { branchId }, org.owner);
      expect(response.status).toBe(200);
    };
    const sourceId = `${slug}-source`;
    await seedUpdate({ id: sourceId, branchId: await branchIdOf(projectId, "preview") });
    return { createBranch, production, projectId, serve, sourceId };
  };

  const expectRefused = async (response: JsonResponse, branch: string) => {
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      message: `Branch "${branch}" is served by protected channel "production" - this needs the Maintainer role on the project.`,
    });
  };

  const publish = async (projectId: string, branch: object, headers: Headers) =>
    post(
      "/api/updates",
      {
        projectId,
        runtimeVersion: "2.0.0",
        platform: "ios",
        message: "publish",
        groupId: crypto.randomUUID(),
        metadata: {},
        assets: [],
        isRollback: true,
        ...branch,
      },
      headers,
    );

  it("refuses a republish through a developer's own channel onto the production branch", async () => {
    const { projectId, sourceId } = await setup("protected-own-channel");
    const productionBranch = await branchIdOf(projectId, "production");
    const own = await post(
      "/api/channels",
      { projectId, name: "mine", branchId: productionBranch },
      developer,
    );
    expect(own.status).toBe(201);

    const refused = await post(
      "/api/updates/republish",
      { sourceUpdateId: sourceId, destinationChannel: "mine" },
      developer,
    );
    expect(refused.status).toBe(403);
  });

  it("protects a branch once the production channel is linked to it", async () => {
    const { createBranch, projectId, serve, sourceId } = await setup("protected-relinked");
    const branchId = await createBranch("release-1");
    const liveId = "protected-relinked-live";
    const republish = async (headers: Headers) =>
      post(
        "/api/updates/republish",
        { sourceUpdateId: sourceId, destinationBranchId: branchId },
        headers,
      );
    const before = await republish(developer);
    expect(before.status).toBe(200);
    await seedUpdate({ id: liveId, branchId, createdAt: "2099-01-01T00:00:00.000Z" });

    await serve(branchId);

    await expectRefused(await republish(developer), "release-1");
    await expectRefused(await publish(projectId, { branch: "release-1" }, developer), "release-1");
    await expectRefused(
      await publish(projectId, { branch: "release-1", branchId }, developer),
      "release-1",
    );
    await expectRefused(
      await patch(`/api/updates/${liveId}/rollout`, { percentage: 50 }, developer),
      "release-1",
    );
    await expectRefused(
      await post(`/api/updates/${liveId}/rollout/complete`, {}, developer),
      "release-1",
    );
    await expectRefused(
      await post(`/api/updates/${liveId}/rollout/revert`, {}, developer),
      "release-1",
    );

    const byMaintainer = await post(`/api/updates/${liveId}/rollout/revert`, {}, maintainer);
    expect(byMaintainer.status).toBe(200);
  });

  it("protects the branch an active rollout sends part of production to", async () => {
    const { createBranch, production, sourceId } = await setup("protected-rollout");
    const branchId = await createBranch("next");
    const started = await post(
      `/api/channels/${production}/rollout`,
      { newBranchId: branchId, percentage: 10 },
      org.owner,
    );
    expect(started.status).toBe(200);

    await expectRefused(
      await post(
        "/api/updates/republish",
        { sourceUpdateId: sourceId, destinationBranchId: branchId },
        developer,
      ),
      "next",
    );
  });

  it("protects a branch that staging and production share, whichever is named", async () => {
    const { createBranch, projectId, serve, sourceId } = await setup("protected-shared");
    const branchId = await createBranch("shared");
    const staging = await post(
      "/api/channels",
      { projectId, name: "staging", branchId },
      org.owner,
    );
    expect(staging.status).toBe(201);
    const republish = async () =>
      post(
        "/api/updates/republish",
        { sourceUpdateId: sourceId, destinationChannel: "staging" },
        developer,
      );
    const before = await republish();
    expect(before.status).toBe(200);

    await serve(branchId);
    await expectRefused(await republish(), "shared");
  });

  it("does not let a rename take a branch into or out of protection", async () => {
    const { createBranch, serve } = await setup("protected-rename");
    const served = await createBranch("release-2");
    const free = await createBranch("feature");
    await serve(served);
    const rename = async (id: string, name: string, headers: Headers) =>
      patch(`/api/branches/${id}`, { name }, headers);

    await expectRefused(await rename(served, "harmless", developer), "release-2");

    await env.DB.prepare(
      `INSERT INTO "protected_environment" ("organization_id", "environment") VALUES (?, 'locked')`,
    )
      .bind(org.organizationId)
      .run();
    const locked = await createBranch("locked");
    const outOf = await rename(locked, "harmless", developer);
    expect(outOf.status).toBe(403);
    const byMaintainer = await rename(locked, "unlocked", maintainer);
    expect(byMaintainer.status).toBe(200);
    const into = await rename(free, "locked", developer);
    expect(into.status).toBe(403);

    const plain = await rename(free, "feature-2", developer);
    expect(plain.status).toBe(200);
  });

  it("keeps the source map of an update it serves for maintainers to replace", async () => {
    const { createBranch, serve } = await setup("protected-sourcemap");
    const branchId = await createBranch("release-3");
    const updateId = "protected-sourcemap-live";
    await seedUpdate({ id: updateId, branchId });
    const sourcemap = `/api/updates/${updateId}/sourcemap`;
    const body = { sha256: "a".repeat(64), byteSize: 5 };
    const byDeveloper = await post(sourcemap, body, developer);
    expect(byDeveloper.status).toBe(201);

    await serve(branchId);
    await expectRefused(await post(sourcemap, body, developer), "release-3");
    await expectRefused(await post(`${sourcemap}/complete`, body, developer), "release-3");
    const reserved = await post(sourcemap, body, maintainer);
    expect(reserved.status).toBe(201);
    const completed = await post(`${sourcemap}/complete`, body, maintainer);
    expect(completed.status).toBe(200);

    // Reading one is not a write to the branch.
    const read = await get(sourcemap, developer);
    await expect(read.json()).resolves.toMatchObject({ updateId, sha256: body.sha256 });
    const download = await get(`${sourcemap}/download`, developer);
    expect(download.status).toBe(200);
  });

  it("keeps a protected name for maintainers to create a branch with", async () => {
    const { projectId } = await setup("protected-create");
    await env.DB.prepare(
      `INSERT INTO "protected_environment" ("organization_id", "environment") VALUES (?, 'staging')`,
    )
      .bind(org.organizationId)
      .run();
    const create = async (name: string, headers: Headers) =>
      post("/api/branches", { projectId, name }, headers);
    const refused = await create("staging", developer);
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({
      message: expect.stringContaining(`Environment "staging" is protected`),
    });
    const own = await create("feature", developer);
    expect(own.status).toBe(201);
    const byMaintainer = await create("staging", maintainer);
    expect(byMaintainer.status).toBe(201);
  });
});
