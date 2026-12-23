import { env } from "cloudflare:workers";

import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, parseCookies, patch, post, postNoBody, put } = setupE2EWorker();

// The signed cookie cache vouches for a browser session for up to five minutes
// after its revocation. What is made with it must not outlast it.
describe("a revoked browser session that the cookie cache still vouches for", () => {
  const ended = expect.objectContaining({ message: "Your session has ended. Sign in again." });

  /** Ends every session of the user but a new one, and returns that one. */
  const revokeOthers = async (email: string) => {
    const second = await post("/api/auth/sign-in/email", { email, password: "SecureP@ss123" });
    const cookie = parseCookies(second);
    const revoked = await post("/api/auth/revoke-other-sessions", {}, { cookie });
    expect(revoked.status).toBe(200);
    return cookie;
  };

  it("mints no robot key and invites nobody", async () => {
    const { createProject, organizationId, owner } = await createOrg("revoked");
    const projectId = await createProject("app");
    const robotBody = (name: string) => ({
      name,
      projectId,
      role: "maintainer",
      publicKey: `age1e2erevoked${name}`,
      fingerprint: `SHA256:e2e-revoked-${name}`,
    });
    const minted = await post("/api/robot-accounts", robotBody("ci"), owner);
    expect(minted.status).toBe(201);
    const { bearerSecret, id: robotId } = await minted.json();

    await revokeOthers("revoked-owner@example.com");

    // The cache still opens the rest of the API.
    const cached = await get("/api/projects", owner);
    expect(cached.status).toBe(200);

    const refused = [
      await post("/api/robot-accounts", robotBody("stolen"), owner),
      await postNoBody(`/api/robot-accounts/${robotId}/rotate`, owner),
      await post("/api/invitations", { email: "guest@example.com", role: "admin" }, owner),
    ];
    expect(refused.map(({ status }) => status)).toStrictEqual([403, 403, 403]);
    const bodies = await Promise.all(refused.map(async (response) => response.json()));
    expect(bodies).toStrictEqual([ended, ended, ended]);

    const [robots, invitations] = await env.DB.batch<{ name: string }>([
      env.DB.prepare(`SELECT "name" FROM "robot_account" WHERE "organization_id" = ?`).bind(
        organizationId,
      ),
      env.DB.prepare(`SELECT "email" FROM "invitation" WHERE "organization_id" = ?`).bind(
        organizationId,
      ),
    ]);
    expect([robots?.results, invitations?.results]).toStrictEqual([[{ name: "ci" }], []]);
    // Not rotated either: the bearer handed out before still signs in.
    const robot = await get(`/api/projects/${projectId}`, {
      authorization: `Bearer ${bearerSecret}`,
    });
    expect(robot.status).toBe(200);
  });

  it("gives nobody a role", async () => {
    const { createProject, join, organizationId, owner } = await createOrg("roles");
    const projectId = await createProject("app");
    await join("guest", { role: "reporter", projectId });
    const memberId = "roles-member-guest";
    const minted = await post(
      "/api/robot-accounts",
      {
        name: "ci",
        projectId,
        role: "reporter",
        publicKey: "age1e2eroles",
        fingerprint: "SHA256:e2e-roles",
      },
      owner,
    );
    const { id: robotId } = await minted.json();
    // A platform superadmin, who can also approve accounts.
    await env.DB.prepare(`UPDATE "user" SET "role" = 'admin' WHERE "email" = ?`)
      .bind("roles-owner@example.com")
      .run();
    const userId = await env.DB.prepare(`SELECT "user_id" FROM "member" WHERE "id" = ?`)
      .bind(memberId)
      .first<string>("user_id");
    await revokeOthers("roles-owner@example.com");

    const role = "maintainer";
    const grant = { principalType: "member", role };
    const refused = [
      await patch(`/api/members/${memberId}`, { role: "admin" }, owner),
      await put(`/api/members/${memberId}/all-projects`, { role }, owner),
      await post(`/api/projects/${projectId}/members`, { ...grant, principalId: memberId }, owner),
      await patch(`/api/projects/${projectId}/members/${memberId}`, grant, owner),
      await patch(`/api/robot-accounts/${robotId}`, { role }, owner),
      await postNoBody(`/api/admin/users/${userId}/approve`, owner),
    ];
    const bodies = await Promise.all(refused.map(async (response) => response.json()));
    expect(bodies).toStrictEqual(refused.map(() => ended));
    expect(refused.map(({ status }) => status)).toStrictEqual(refused.map(() => 403));

    const roles = await env.DB.prepare(
      `SELECT (SELECT "role" FROM "member" WHERE "id" = ?1) AS "org",
         (SELECT group_concat("role") FROM "project_member" WHERE "principal_id" = ?1) AS "project",
         (SELECT count(*) FROM "org_project_member" WHERE "organization_id" = ?2) AS "allProjects",
         (SELECT "project_role" FROM "robot_account" WHERE "id" = ?3) AS "robot"`,
    )
      .bind(memberId, organizationId, robotId)
      .first();
    expect(roles).toStrictEqual({
      org: "member",
      project: "reporter",
      allProjects: 0,
      robot: "reporter",
    });
  });
});
