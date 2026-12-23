import { env } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { parseCookies, post } = setupE2EWorker();

describe("Project grants on an invitation", () => {
  let cookie: string;
  let ownProjectId: string;

  const invite = async (email: string, projectIds: readonly string[]) =>
    post(
      "/api/invitations",
      {
        email,
        role: "member",
        projects: projectIds.map((projectId) => ({ projectId, role: "developer" })),
      },
      { cookie },
    );

  beforeAll(async () => {
    const signedUp = await post("/api/auth/sign-up/email", {
      name: "Grant Owner",
      email: "grant-owner@example.com",
      password: "SecureP@ss123",
    });
    const created = await post(
      "/api/auth/organization/create",
      { name: "Grants", slug: "grants" },
      { cookie: parseCookies(signedUp) },
    );
    const { id: organizationId } = await created.json();
    const activated = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: parseCookies(signedUp) },
    );
    cookie = parseCookies(activated);
    const project = await post("/api/projects", { name: "Own", slug: "own" }, { cookie });
    ({ id: ownProjectId } = await project.json());
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES ('foreign-org', 'Foreign', 'foreign', '2026-01-01T00:00:00Z')`,
      ),
      env.DB.prepare(
        `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES ('foreign-project', 'foreign-org', 'Secret', 'secret', '2026-01-01T00:00:00Z')`,
      ),
    ]);
  });

  it("stores the grants of the organization's own projects", async () => {
    const res = await invite("granted@example.com", [ownProjectId]);
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const grant = await env.DB.prepare(
      `SELECT "project_id", "role" FROM "invitation_project_grant" WHERE "invitation_id" = ?`,
    )
      .bind(id)
      .first();
    expect(grant).toStrictEqual({ project_id: ownProjectId, role: "developer" });
  });

  it.each(["foreign-project", "missing-project"])(
    "refuses %s without writing an invitation or telling the two cases apart",
    async (projectId) => {
      const res = await invite("refused@example.com", [ownProjectId, projectId]);
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toMatchObject({
        message: `Project not found: ${projectId}`,
      });
      const row = await env.DB.prepare(
        `SELECT "id" FROM "invitation" WHERE "email" = 'refused@example.com'`,
      ).first();
      expect(row).toBeNull();
    },
  );
});
