import { env } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, parseCookies, patch, post } = setupE2EWorker();

// ── Cross-flow: auth → org → invite → accept → members CRUD ─────

describe("Organization members cross-flow", () => {
  let cookiesA: string;
  let cookiesB: string;
  let organizationId: string;
  let invitationId: string;
  let memberAId: string;
  let memberBId: string;

  // ── Section 1: User A signup + org creation ────────────────────

  it("user A registers and creates an org", async () => {
    const signupRes = await post("/api/auth/sign-up/email", {
      name: "Owner Alice",
      email: "alice@example.com",
      password: "SecureP@ss123",
    });
    expect(signupRes.status).toBe(200);
    cookiesA = parseCookies(signupRes);

    const orgRes = await post(
      "/api/auth/organization/create",
      { name: "Alice Org", slug: "alice-org" },
      { cookie: cookiesA },
    );
    expect(orgRes.status).toBe(200);
    const orgBody = await orgRes.json();
    organizationId = orgBody.id;
    cookiesA = parseCookies(orgRes) || cookiesA;

    const setActiveRes = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookiesA },
    );
    expect(setActiveRes.status).toBe(200);
    cookiesA = parseCookies(setActiveRes) || cookiesA;
  });

  // ── Section 2: Invite user B ───────────────────────────────────

  it("user A invites user B by email", async () => {
    const res = await post(
      "/api/invitations",
      { email: "bob@example.com", role: "member" },
      { cookie: cookiesA },
    );
    expect(res.status).toBe(201);
    ({ id: invitationId } = await res.json());
  });

  it("invitation appears in pending list", async () => {
    const res = await get("/api/invitations", { cookie: cookiesA });
    expect(res.status).toBe(200);
    const { items } = await res.json();
    expect(items).toContainEqual(
      expect.objectContaining({
        id: invitationId,
        email: "bob@example.com",
        role: "member",
        status: "pending",
      }),
    );
  });

  // ── Section 3: User B signup + accept invitation ───────────────

  it("user B registers with the invited email", async () => {
    const res = await post("/api/auth/sign-up/email", {
      name: "Member Bob",
      email: "bob@example.com",
      password: "SecureP@ss123",
    });
    expect(res.status).toBe(200);

    // Production users sign in through GitHub OAuth with a pre-verified email;
    // the email/password test path leaves email_verified=0, which better-auth's
    // org plugin blocks from accepting invitations. Verify in D1, then re-sign-in
    // so the refreshed session (compact cookie cache) carries the verified state.
    await env.DB.prepare(`UPDATE "user" SET "email_verified" = 1 WHERE "email" = ?`)
      .bind("bob@example.com")
      .run();
    const signin = await post("/api/auth/sign-in/email", {
      email: "bob@example.com",
      password: "SecureP@ss123",
    });
    expect(signin.status).toBe(200);
    cookiesB = parseCookies(signin);
  });

  it("user B accepts the invitation", async () => {
    const res = await post(
      "/api/auth/organization/accept-invitation",
      { invitationId },
      { cookie: cookiesB },
    );
    expect(res.status).toBe(200);

    const active = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookiesB },
    );
    expect(active.status).toBe(200);
    cookiesB = parseCookies(active);
    const projects = await get("/api/projects", { cookie: cookiesB });
    expect(projects.status).toBe(200);
  });

  // ── Section 4: Verify member list ──────────────────────────────

  it("member list shows both users", async () => {
    const res = await get(`/api/auth/organization/list-members?organizationId=${organizationId}`, {
      cookie: cookiesA,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const members = Array.isArray(body) ? body : (body.members ?? body);
    expect(members).toHaveLength(2);

    const bob = members.find(
      (member: { user: { email: string } }) => member.user.email === "bob@example.com",
    );
    expect(bob).toBeDefined();
    expect(bob.role).toBe("member");
    memberBId = bob.id;
    memberAId = members.find(
      (member: { user: { email: string } }) => member.user.email === "alice@example.com",
    ).id;
  });

  // ── Section 5: Org role — invited members start as "member" ────
  //
  // Under GITLAB-RBAC member.role is `owner | admin | member`; invited members
  // land as plain members (or admin when the OWNER invites with role=admin).
  // Role changes flow through the IAM PATCH /api/members/:id route; better-auth's
  // update-member-role is disabled.

  it("user B starts as a plain member", async () => {
    const res = await get(`/api/auth/organization/list-members?organizationId=${organizationId}`, {
      cookie: cookiesA,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const members = Array.isArray(body) ? body : (body.members ?? body);
    const bob = members.find(
      (member: { user: { email: string } }) => member.user.email === "bob@example.com",
    );
    expect(bob.role).toBe("member");
  });

  it("a plain member administers nothing", async () => {
    const cookie = cookiesB;
    const project = await post(
      "/api/projects",
      { name: "Alice App", slug: "alice-app" },
      { cookie: cookiesA },
    );
    const { id: projectId } = await project.json();
    const invited = await post(
      "/api/invitations",
      { email: "carol@example.com" },
      { cookie: cookiesA },
    );
    const { id: openInvitationId } = await invited.json();

    const refused = await Promise.all([
      del(`/api/members/${memberAId}`, { cookie }),
      patch(`/api/members/${memberBId}`, { role: "admin" }, { cookie }),
      get("/api/invitations", { cookie }),
      post("/api/invitations", { email: "dave@example.com" }, { cookie }),
      del(`/api/invitations/${openInvitationId}`, { cookie }),
      patch("/api/organization", { name: "Bob Org" }, { cookie }),
      post(
        "/api/robot-accounts",
        {
          name: "bob-ci",
          projectId,
          role: "developer",
          publicKey: "age1synthetic",
          fingerprint: "SHA256:synthetic",
        },
        { cookie },
      ),
    ]);
    expect(refused.map((res) => res.status)).toStrictEqual([403, 403, 403, 403, 403, 403, 403]);
  });

  it("an organization admin invites members, but the admin role is the owner's to give", async () => {
    const promoted = await patch(
      `/api/members/${memberBId}`,
      { role: "admin" },
      { cookie: cookiesA },
    );
    expect(promoted.status).toBe(200);
    const cookie = cookiesB;

    const invited = await post("/api/invitations", { email: "dave@example.com" }, { cookie });
    expect(invited.status).toBe(201);
    const { id } = await invited.json();
    const listed = await get("/api/invitations", { cookie });
    expect(listed.status).toBe(200);
    const cancelled = await del(`/api/invitations/${id}`, { cookie });
    expect(cancelled.status).toBe(200);
    const renamed = await patch("/api/organization", { name: "Alice Organization" }, { cookie });
    expect(renamed.status).toBe(200);

    const refusals = await Promise.all(
      [
        post("/api/invitations", { email: "eve@example.com", role: "admin" }, { cookie }),
        patch(`/api/members/${memberBId}`, { role: "member" }, { cookie }),
        del(`/api/members/${memberAId}`, { cookie }),
      ].map(async (request) => {
        const res = await request;
        const { message } = await res.json();
        return [res.status, message];
      }),
    );
    expect(refusals).toStrictEqual([
      [403, "Only an owner can invite an admin"],
      [403, "Only an owner can grant or revoke the admin role"],
      [403, "Only an owner can remove an owner"],
    ]);
  });

  // ── Section 6: Remove member via the IAM-gated endpoint ────────
  //
  // Removal goes through DELETE /api/members/:id; better-auth's
  // organization/remove-member is disabled. Bob is an admin by now, whom only
  // the owner can remove.

  it("the last owner cannot be removed (409 last-owner guard)", async () => {
    const res = await del(`/api/members/${memberAId}`, { cookie: cookiesA });
    expect(res.status).toBe(409);
  });

  it("user A removes user B via DELETE /api/members/:id", async () => {
    const res = await del(`/api/members/${memberBId}`, { cookie: cookiesA });
    expect(res.status).toBe(200);
  });

  it("user B's open session no longer reaches the organization", async () => {
    // The same cookies answered 200 before the removal.
    const res = await get("/api/projects", { cookie: cookiesB });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      message: "Not a member of the active organization",
    });
  });

  it("member list shows only user A", async () => {
    const res = await get(`/api/auth/organization/list-members?organizationId=${organizationId}`, {
      cookie: cookiesA,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const members = Array.isArray(body) ? body : (body.members ?? body);
    expect(members).toHaveLength(1);
    expect(members[0].user.email).toBe("alice@example.com");
  });
});
