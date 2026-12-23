import { env } from "cloudflare:workers";

import { createOrg } from "../helpers/e2e-org";
import { jsonOf, setupE2EWorker, statusOf } from "../helpers/e2e-worker-pool";

const { del, get, post, put } = setupE2EWorker();

type Actor = Awaited<ReturnType<typeof createOrg>>["owner"];
let created = 0;

const setup = async () => {
  created += 1;
  const org = await createOrg(`logo-${created}`);
  const projectId = await org.createProject("app");
  return { ...org, projectId };
};

const logoUrl = async (projectId: string, actor: Actor) => {
  const project = await jsonOf(get(`/api/projects/${projectId}`, actor));
  return project.logoUrl;
};

/** Ask for the upload address, as the console does, and give the key it names. */
const uploadKey = async (path: string, actor: Actor): Promise<string> => {
  const response = await post(`${path}/upload-url`, { contentType: "image/png" }, actor);
  expect(response.status).toBe(200);
  const { key } = await response.json();
  return key;
};

describe("logos", () => {
  it.each(["project", "organization"] as const)("sets and removes the %s logo", async (kind) => {
    const { owner, projectId } = await setup();
    const path = kind === "project" ? `/api/projects/${projectId}/logo` : "/api/organization/logo";
    await expect(statusOf(put(path, {}, owner))).resolves.toBe(400);

    const key = await uploadKey(path, owner);
    await env.ASSETS_BUCKET.put(key, "png", { httpMetadata: { contentType: "image/png" } });
    const set = await put(path, {}, owner);
    expect(set.status).toBe(200);
    const body = await set.json();
    expect(body.logoUrl).toContain(`/${key}?v=`);

    await expect(statusOf(del(path, owner))).resolves.toBe(200);
    await expect(env.ASSETS_BUCKET.head(key)).resolves.toBeNull();
  });

  it("drops an upload that is no image, and keeps the project without a logo", async () => {
    const { owner, projectId } = await setup();
    const path = `/api/projects/${projectId}/logo`;
    const key = await uploadKey(path, owner);
    await env.ASSETS_BUCKET.put(key, "<html>", { httpMetadata: { contentType: "text/html" } });
    await expect(statusOf(put(path, {}, owner))).resolves.toBe(400);
    await expect(env.ASSETS_BUCKET.head(key)).resolves.toBeNull();
    await expect(logoUrl(projectId, owner)).resolves.toBeNull();
  });

  it("changes only the caller's project, for a maintainer", async () => {
    const ours = await setup();
    const theirs = await setup();
    const path = `/api/projects/${ours.projectId}/logo`;
    const key = await uploadKey(path, ours.owner);
    await env.ASSETS_BUCKET.put(key, "png", { httpMetadata: { contentType: "image/png" } });
    await expect(statusOf(put(path, {}, ours.owner))).resolves.toBe(200);
    const url = await logoUrl(ours.projectId, ours.owner);

    const reporter = await ours.join("reporter", { role: "reporter", projectId: ours.projectId });
    const attempts = async (actor: Actor) =>
      Promise.all([
        statusOf(del(path, actor)),
        statusOf(put(path, {}, actor)),
        statusOf(post(`${path}/upload-url`, { contentType: "image/png" }, actor)),
      ]);
    await expect(attempts(reporter)).resolves.toStrictEqual([403, 403, 403]);
    await expect(attempts(theirs.owner)).resolves.toStrictEqual([404, 404, 404]);
    await expect(statusOf(del("/api/organization/logo", reporter))).resolves.toBe(403);
    await expect(env.ASSETS_BUCKET.head(key)).resolves.not.toBeNull();
    await expect(logoUrl(ours.projectId, ours.owner)).resolves.toBe(url);
    await expect(logoUrl(theirs.projectId, theirs.owner)).resolves.toBeNull();
  });
});
