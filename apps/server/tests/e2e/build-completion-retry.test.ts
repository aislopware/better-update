import { createHash } from "node:crypto";

import { env } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, parseCookies, post } = setupE2EWorker();

const sha256 = createHash("sha256").update("example build").digest("hex");
const byteSize = 13;
const artifact = { sha256, byteSize };

// A client that loses the response to a completion sends the same one again.
describe("Repeated build completion", () => {
  let cookies: string;
  let projectId: string;

  const signUpWithOrg = async (name: string) => {
    const signup = await post("/api/auth/sign-up/email", {
      name,
      email: `${name}@example.com`,
      password: "SecureP@ss123",
    });
    const cookie = parseCookies(signup);
    const org = await post("/api/auth/organization/create", { name, slug: name }, { cookie });
    const { id: organizationId } = await org.json();
    const active = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: parseCookies(org) || cookie },
    );
    expect(active.status).toBe(200);
    return parseCookies(active) || cookie;
  };

  beforeAll(async () => {
    cookies = await signUpWithOrg("completion-retry");
    const project = await post(
      "/api/projects",
      { name: "Completion", slug: "completion" },
      { cookie: cookies },
    );
    ({ id: projectId } = await project.json());
  });

  const reserve = async () => {
    const response = await post(
      "/api/builds",
      {
        projectId,
        platform: "android",
        distribution: "direct",
        artifactFormat: "apk",
        appVersion: "1.0.0",
        sha256,
        byteSize,
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const { id } = await response.json<{ id: string }>();
    return id;
  };

  const complete = async (id: string, body: object = artifact, cookie = cookies) =>
    post(`/api/builds/${id}/complete`, body, { cookie });

  const completionAudits = async (id: string) =>
    env.DB.prepare(
      `SELECT count(*) AS "count" FROM "audit_logs" WHERE "resource_id" = ? AND "action" = 'build.complete'`,
    )
      .bind(id)
      .first("count");

  it("answers with the stored build after the reservation is gone", async () => {
    const id = await reserve();
    const first = await complete(id);
    expect(first.status).toBe(200);
    const build = await first.json();

    const second = await complete(id);
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toStrictEqual(build);
    await expect(completionAudits(id)).resolves.toBe(1);
  });

  it("finishes a completion that stopped after storing the build", async () => {
    const id = await reserve();
    const reservation = await env.BUILD_RESERVATIONS.get(id);
    const first = await complete(id);
    const build = await first.json();
    // The state a failure between the insert and the last step leaves behind.
    await env.BUILD_RESERVATIONS.put(id, reservation!);
    await env.DB.prepare(`DELETE FROM "audit_logs" WHERE "resource_id" = ?`).bind(id).run();

    const second = await complete(id);
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toStrictEqual(build);
    await expect(completionAudits(id)).resolves.toBe(1);
    await expect(env.BUILD_RESERVATIONS.get(id)).resolves.toBeNull();

    const list = await get(`/api/builds?projectId=${projectId}`, { cookie: cookies });
    const { items } = await list.json<{ items: { id: string }[] }>();
    expect(items.filter((item) => item.id === id)).toHaveLength(1);
  });

  it("refuses a repeat with other artifact metadata, from another org, or for an unknown id", async () => {
    const id = await reserve();
    await expect(complete(id).then((response) => response.status)).resolves.toBe(200);

    const mismatch = await complete(id, { sha256, byteSize: byteSize + 1 });
    expect(mismatch.status).toBe(400);
    const outsider = await complete(id, undefined, await signUpWithOrg("completion-outsider"));
    expect(outsider.status).toBe(404);
    const unknown = await complete("00000000-0000-4000-8000-000000000000");
    expect(unknown.status).toBe(404);
  });
});
