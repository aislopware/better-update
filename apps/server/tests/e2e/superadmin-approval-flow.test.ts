import { env } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, post, postNoBody, parseCookies } = setupE2EWorker();

// Test-mode sign-ups are auto-approved (see auth.ts databaseHooks). We drive the
// gate deterministically by toggling `approved`/`role` straight in D1, mirroring
// the org-role e2e pattern — the middleware reads both fresh from D1 per request.
const setApproved = async (userId: string, approved: boolean): Promise<void> => {
  await env.DB.prepare(`UPDATE "user" SET "approved" = ? WHERE "id" = ?`)
    .bind(approved ? 1 : 0, userId)
    .run();
};

const setRole = async (userId: string, role: string): Promise<void> => {
  await env.DB.prepare(`UPDATE "user" SET "role" = ? WHERE "id" = ?`).bind(role, userId).run();
};

const signUp = async (name: string, email: string) => {
  const response = await post("/api/auth/sign-up/email", {
    name,
    email,
    password: "SecureP@ss123",
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  return { userId: body.user.id as string, cookies: parseCookies(response) };
};

const createOrgAndActivate = async (cookies: string, name: string, slug: string) => {
  const orgResponse = await post(
    "/api/auth/organization/create",
    { name, slug },
    { cookie: cookies },
  );
  expect(orgResponse.status).toBe(200);
  const org = await orgResponse.json();
  const afterCreate = parseCookies(orgResponse) || cookies;
  const activeResponse = await post(
    "/api/auth/organization/set-active",
    { organizationId: org.id },
    { cookie: afterCreate },
  );
  expect(activeResponse.status).toBe(200);
  return parseCookies(activeResponse) || afterCreate;
};

describe("Approval gate", () => {
  let pendingUserId: string;
  let pendingCookies: string;

  it("registers a user, then holds an unapproved user out of the management API", async () => {
    const { userId, cookies } = await signUp("Pending User", "pending@example.com");
    pendingUserId = userId;
    pendingCookies = cookies;

    await setApproved(pendingUserId, false);

    const response = await get("/api/projects", { cookie: pendingCookies });
    expect(response.status).toBe(403);
  });

  it("blocks org creation for an unapproved user", async () => {
    const response = await post(
      "/api/auth/organization/create",
      { name: "Pending Org", slug: "pending-org" },
      { cookie: pendingCookies },
    );
    expect(response.status).toBe(403);
    const created = await env.DB.prepare(`SELECT "id" FROM "organization" WHERE "slug" = ?`)
      .bind("pending-org")
      .first();
    expect(created).toBeNull();
  });

  it("lets the user through once approved", async () => {
    await setApproved(pendingUserId, true);
    const cookies = await createOrgAndActivate(pendingCookies, "Approved Org", "approved-org");
    const response = await post(
      "/api/projects",
      { name: "P", slug: "approved-proj" },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
  });
});

describe("Superadmin admin API", () => {
  let superCookies: string;
  let targetUserId: string;

  it("lists users for a superadmin", async () => {
    const { userId, cookies } = await signUp("Super Admin", "super@example.com");
    await setRole(userId, "admin");
    superCookies = await createOrgAndActivate(cookies, "Super Org", "super-org");

    const response = await get("/api/admin/users", { cookie: superCookies });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.total).toBeGreaterThanOrEqual(2);
  });

  it("rejects the admin API for a non-superadmin", async () => {
    const { cookies } = await signUp("Plain User", "plain@example.com");
    const orgCookies = await createOrgAndActivate(cookies, "Plain Org", "plain-org");
    const response = await get("/api/admin/users", { cookie: orgCookies });
    expect(response.status).toBe(403);
  });

  it("approves then revokes a user", async () => {
    const { userId } = await signUp("Target User", "target@example.com");
    targetUserId = userId;
    await setApproved(targetUserId, false);

    const approve = await postNoBody(`/api/admin/users/${targetUserId}/approve`, {
      cookie: superCookies,
    });
    expect(approve.status).toBe(200);
    const approveBody = await approve.json();
    expect(approveBody.approved).toBe(true);

    const revoke = await postNoBody(`/api/admin/users/${targetUserId}/revoke`, {
      cookie: superCookies,
    });
    expect(revoke.status).toBe(200);
    const revokeBody = await revoke.json();
    expect(revokeBody.approved).toBe(false);
  });

  it("reaches the sessions the user already has", async () => {
    const { userId, cookies } = await signUp("Waiting User", "waiting@example.com");
    const approvedInSession = async () => {
      const response = await get("/api/auth/get-session?disableCookieCache=true", {
        cookie: cookies,
      });
      const { user } = await response.json();
      return user.approved as boolean;
    };

    await postNoBody(`/api/admin/users/${userId}/revoke`, { cookie: superCookies });
    await expect(approvedInSession()).resolves.toBe(false);

    await postNoBody(`/api/admin/users/${userId}/approve`, { cookie: superCookies });
    await expect(approvedInSession()).resolves.toBe(true);
  });

  it("returns 404 approving an unknown user", async () => {
    const response = await postNoBody("/api/admin/users/does-not-exist/approve", {
      cookie: superCookies,
    });
    expect(response.status).toBe(404);
  });
});

describe("a user whose approval was revoked", () => {
  const PENDING = "Account pending superadmin approval";

  const expectPending = async (responses: readonly Response[]) => {
    expect(responses.map((response) => response.status)).toStrictEqual(responses.map(() => 403));
    const bodies = await Promise.all(
      responses.map(async (response) => response.json<{ message: string }>()),
    );
    expect(new Set(bodies.map((body) => body.message))).toStrictEqual(new Set([PENDING]));
  };

  /** The owner of an organization, signed in to the console and the CLI, then revoked. */
  const revokedOwner = async (slug: string) => {
    const { userId, cookies } = await signUp(slug, `${slug}@example.com`);
    const cookie = await createOrgAndActivate(cookies, slug, slug);
    const session = await get("/api/auth/get-session", { cookie });
    const { session: current } = await session.json();
    const generated = await get("/api/auth/one-time-token/generate", { cookie });
    const { token } = await generated.json();
    const cli = await post("/api/auth/one-time-token/verify", { token });
    expect(cli.status).toBe(200);
    await setApproved(userId, false);
    return {
      organizationId: current.activeOrganizationId as string,
      browser: { cookie },
      cli: { authorization: `Bearer ${cli.headers.get("set-auth-token")}` },
    };
  };

  it("cannot download builds", async () => {
    const { browser, cli } = await revokedOwner("revoked-download");
    const responses = await Promise.all(
      [browser, cli].flatMap((headers) =>
        ["artifact", "install-apk"].map(async (name) =>
          get(`/api/builds/missing-build/${name}`, headers),
        ),
      ),
    );
    await expectPending(responses);
  });

  it("cannot use Better Auth's organization routes", async () => {
    const { browser, cli, organizationId } = await revokedOwner("revoked-organization");
    const approved = await signUp("Approved User", "approved-elsewhere@example.com");

    const responses = [
      await post("/api/auth/organization/delete", { organizationId }, browser),
      await get(`/api/auth/organization/list-members?organizationId=${organizationId}`, browser),
      await get(`/api/auth/organization/list-members?organizationId=${organizationId}`, cli),
      // The endpoint acts for the bearer, so an approved user's cookie must not
      // vouch for it.
      await get(`/api/auth/organization/list-members?organizationId=${organizationId}`, {
        ...cli,
        cookie: approved.cookies,
      }),
    ];

    await expectPending(responses);
    const kept = await env.DB.prepare(`SELECT "id" FROM "organization" WHERE "id" = ?`)
      .bind(organizationId)
      .first("id");
    expect(kept).toBe(organizationId);
  });

  it("can still accept an invitation, as one who was never approved can", async () => {
    const owner = await signUp("Inviting Owner", "inviting-owner@example.com");
    const cookie = await createOrgAndActivate(owner.cookies, "Inviting Org", "inviting-org");
    const invited = await post(
      "/api/invitations",
      { email: "invitee@example.com", role: "member" },
      { cookie },
    );
    expect(invited.status).toBe(201);
    const { id: invitationId } = await invited.json();
    const invitee = await signUp("Invitee", "invitee@example.com");
    await setApproved(invitee.userId, false);

    const accepted = await post(
      "/api/auth/organization/accept-invitation",
      { invitationId },
      { cookie: invitee.cookies },
    );

    expect(accepted.status).toBe(200);
  });
});
