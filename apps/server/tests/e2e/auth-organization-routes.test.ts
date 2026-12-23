import { env } from "cloudflare:workers";

import { createAuth, DISABLED_ORGANIZATION_PATHS } from "../../src/auth";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, parseCookies, post } = setupE2EWorker();

// The organization routes the web console, the CLI or an invited user needs.
const KEPT_ORGANIZATION_PATHS = [
  "/organization/create",
  "/organization/list",
  "/organization/set-active",
  "/organization/delete",
  "/organization/list-members",
  "/organization/accept-invitation",
  "/organization/reject-invitation",
  "/organization/get-invitation",
  "/organization/list-user-invitations",
  "/organization/check-slug",
  "/organization/get-organization",
  "/organization/has-permission",
  "/organization/get-active-member",
  "/organization/get-active-member-role",
];

describe("Better Auth organization routes", () => {
  let cookie: string;
  let organizationId: string;
  let targetMemberId: string;

  const memberRole = async (id: string) =>
    env.DB.prepare(`SELECT "role" FROM "member" WHERE "id" = ?`).bind(id).first("role");

  /** Someone with a pending invitation tries to join the full organization. */
  const joinWithInvitation = async () => {
    const email = "routes-hundredth@example.com";
    const inviterId = await env.DB.prepare(
      `SELECT "user_id" FROM "member" WHERE "organization_id" = ? AND "role" = 'owner'`,
    )
      .bind(organizationId)
      .first("user_id");
    const invitationId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO "invitation" ("id", "organization_id", "email", "role", "status", "expires_at", "inviter_id", "created_at") VALUES (?, ?, ?, 'member', 'pending', ?, ?, ?)`,
    )
      .bind(
        invitationId,
        organizationId,
        email,
        new Date(Date.now() + 86_400_000).toISOString(),
        inviterId,
        new Date().toISOString(),
      )
      .run();
    const credentials = { email, password: "SecureP@ss123" };
    await post("/api/auth/sign-up/email", { name: "Hundredth", ...credentials });
    await env.DB.prepare(`UPDATE "user" SET "email_verified" = 1 WHERE "email" = ?`)
      .bind(email)
      .run();
    const signedIn = await post("/api/auth/sign-in/email", credentials);
    return post(
      "/api/auth/organization/accept-invitation",
      { invitationId },
      { cookie: parseCookies(signedIn) },
    );
  };

  // An admin who is not the owner: the plugin's own access control would let
  // them through on most of these routes.
  beforeAll(async () => {
    const signUp = async (name: string) => {
      const response = await post("/api/auth/sign-up/email", {
        name,
        email: `${name}@example.com`,
        password: "SecureP@ss123",
      });
      expect(response.status).toBe(200);
      const { user } = await response.json();
      return { cookie: parseCookies(response), userId: user.id as string };
    };
    const owner = await signUp("routes-owner");
    const created = await post(
      "/api/auth/organization/create",
      { name: "Routes", slug: "auth-organization-routes" },
      { cookie: owner.cookie },
    );
    expect(created.status).toBe(200);
    ({ id: organizationId } = await created.json());

    const addMember = async (userId: string, role: string) => {
      const id = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, ?, ?)`,
      )
        .bind(id, organizationId, userId, role, new Date().toISOString())
        .run();
      return id;
    };
    const admin = await signUp("routes-admin");
    await addMember(admin.userId, "admin");
    const target = await signUp("routes-target");
    targetMemberId = await addMember(target.userId, "member");

    const activated = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: admin.cookie },
    );
    expect(activated.status).toBe(200);
    cookie = parseCookies(activated) || admin.cookie;
  });

  it("are each either kept or disabled", () => {
    const registered = Object.values(createAuth(env).api)
      .map((endpoint) => (endpoint as { path?: string }).path)
      .filter((path) => path?.startsWith("/organization/"));

    expect(new Set(registered)).toStrictEqual(
      new Set([...KEPT_ORGANIZATION_PATHS, ...DISABLED_ORGANIZATION_PATHS]),
    );
  });

  it.each(DISABLED_ORGANIZATION_PATHS)("%s answers 404 to an organization admin", async (path) => {
    const body = {
      organizationId,
      memberId: targetMemberId,
      memberIdOrEmail: targetMemberId,
      email: "routes-invited@example.com",
      role: "admin",
      data: { name: "Changed" },
    };

    const posted = await post(`/api/auth${path}`, body, { cookie });
    expect(posted.status).toBe(404);
    const withSlash = await post(`/api/auth${path}/`, body, { cookie });
    expect(withSlash.status).toBe(404);
    const read = await get(`/api/auth${path}?organizationId=${organizationId}`, { cookie });
    expect(read.status).toBe(404);

    await expect(memberRole(targetMemberId)).resolves.toBe("member");
  });

  it("still lists the members", async () => {
    const response = await get(
      `/api/auth/organization/list-members?organizationId=${organizationId}`,
      { cookie },
    );
    expect(response.status).toBe(200);
    const { members } = await response.json();
    expect(members).toHaveLength(3);
  });

  // One bound parameter per member plus the LIMIT must fit D1's 100.
  it("still lists the members of an organization at the member limit", async () => {
    const extra = Array.from({ length: 96 }, (_unused, index) => `routes-extra-${index}`);
    await env.DB.batch(
      extra.flatMap((id) => [
        env.DB.prepare(
          `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES (?, ?, ?, 1, ?, ?)`,
        ).bind(id, id, `${id}@example.com`, new Date().toISOString(), new Date().toISOString()),
        env.DB.prepare(
          `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, 'member', ?)`,
        ).bind(`member-${id}`, organizationId, id, new Date().toISOString()),
      ]),
    );

    const response = await get(
      `/api/auth/organization/list-members?organizationId=${organizationId}`,
      { cookie },
    );
    expect(response.status).toBe(200);
    const { members } = await response.json();
    expect(members).toHaveLength(99);

    const joined = await joinWithInvitation();
    expect(joined.status).toBe(403);
  });

  // An organization can hold more members than the limit from before there was one.
  it("lists every member over the limit, a page at a time", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") SELECT 'routes-over-' || "value", 'Over', 'routes-over-' || "value" || '@example.com', 1, ?1, ?1 FROM json_each(?2)`,
      ).bind(
        new Date().toISOString(),
        JSON.stringify(Array.from({ length: 102 }, (_unused, index) => index)),
      ),
      env.DB.prepare(
        `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") SELECT 'member-' || "id", ?, "id", 'member', "created_at" FROM "user" WHERE "id" LIKE 'routes-over-%'`,
      ).bind(organizationId),
    ]);
    const page = async (query: string) => {
      const response = await get(
        `/api/auth/organization/list-members?organizationId=${organizationId}${query}`,
        { cookie },
      );
      expect(response.status).toBe(200);
      const { members, total } = await response.json();
      expect(total).toBe(201);
      return members as { readonly id: string; readonly createdAt: string }[];
    };

    const pages = await Promise.all(
      [0, 99, 198].map(async (offset) => page(`&limit=99&offset=${offset}`)),
    );
    expect(pages.map((members) => members.length)).toStrictEqual([99, 99, 3]);
    expect(new Set(pages.flat().map((member) => member.id)).size).toBe(201);
    // Oldest first without asking for it, so that the pages continue one another.
    const joined = pages.flat().map((member) => member.createdAt);
    expect(joined).toStrictEqual(joined.toSorted());

    // More than one statement can bind, no limit at all, or a pointless one.
    const capped = ["&limit=100", "&limit=100000", "&limit=0", "&limit=-1", ""];
    await expect(Promise.all(capped.map(page))).resolves.toStrictEqual(capped.map(() => pages[0]));
    await expect(page("&limit=5")).resolves.toHaveLength(5);
  });
});
