import { env } from "cloudflare:workers";

import { callWith, interleave, withLostReply } from "../helpers/binding-faults";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, parseCookies, patch, post } = setupE2EWorker();

// Who may invite and remove whom, in one organization with an owner, two admins
// and two plain members.
describe("Membership rules", () => {
  let organizationId: string;
  let owner: string;

  const signUp = async (name: string) => {
    const credentials = { email: `${name}@example.com`, password: "SecureP@ss123" };
    const response = await post("/api/auth/sign-up/email", { name, ...credentials });
    expect(response.status).toBe(200);
    // Better Auth lets only a verified address accept an invitation, and the
    // session keeps a copy of the user, so sign in again after the change.
    await env.DB.prepare(`UPDATE "user" SET "email_verified" = 1 WHERE "email" = ?`)
      .bind(credentials.email)
      .run();
    const signedIn = await post("/api/auth/sign-in/email", credentials);
    const { user } = await signedIn.json();
    return { cookie: parseCookies(signedIn), userId: user.id as string };
  };

  const activate = async (cookie: string) => {
    const response = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie },
    );
    expect(response.status).toBe(200);
    return parseCookies(response);
  };

  const join = async (name: string, role: "owner" | "admin" | "member") => {
    const { cookie, userId } = await signUp(name);
    const memberId = `member-${name}`;
    await env.DB.prepare(
      `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(memberId, organizationId, userId, role, new Date().toISOString())
      .run();
    return { cookie: await activate(cookie), memberId, userId };
  };

  const memberExists = async (memberId: string) =>
    (await env.DB.prepare(`SELECT "id" FROM "member" WHERE "id" = ?`).bind(memberId).first()) !==
    null;

  const audited = async (action: string, resourceId: string) => {
    const { results } = await env.DB.prepare(
      `SELECT "metadata" FROM "audit_logs" WHERE "action" = ? AND "resource_id" = ?`,
    )
      .bind(action, resourceId)
      .all<{ metadata: string }>();
    return results.map((row) => JSON.parse(row.metadata) as unknown);
  };

  const accept = async (invitationId: string, cookie: string) =>
    post("/api/auth/organization/accept-invitation", { invitationId }, { cookie });

  beforeAll(async () => {
    const { cookie } = await signUp("rules-owner");
    const created = await post(
      "/api/auth/organization/create",
      { name: "Rules", slug: "membership-rules" },
      { cookie },
    );
    ({ id: organizationId } = await created.json());
    owner = await activate(cookie);
  });

  describe("removal", () => {
    it("an admin cannot remove another admin, unless they are a platform superadmin", async () => {
      const admin = await join("rules-admin-a", "admin");
      const target = await join("rules-admin-b", "admin");

      const refused = await del(`/api/members/${target.memberId}`, { cookie: admin.cookie });
      expect(refused.status).toBe(403);
      await expect(refused.json()).resolves.toMatchObject({
        message: "Only an owner or a platform superadmin can remove an admin",
      });
      await expect(memberExists(target.memberId)).resolves.toBe(true);

      await env.DB.prepare(`UPDATE "user" SET "role" = 'admin' WHERE "id" = ?`)
        .bind(admin.userId)
        .run();
      const removed = await del(`/api/members/${target.memberId}`, { cookie: admin.cookie });
      expect(removed.status).toBe(200);
      await expect(memberExists(target.memberId)).resolves.toBe(false);
    });

    it("an admin removes a plain member", async () => {
      const admin = await join("rules-admin-c", "admin");
      const target = await join("rules-target", "member");
      const removed = await del(`/api/members/${target.memberId}`, { cookie: admin.cookie });
      expect(removed.status).toBe(200);
      await expect(memberExists(target.memberId)).resolves.toBe(false);
    });

    it.each(["admin", "member"] as const)("lets a %s leave by themselves", async (role) => {
      const { cookie, memberId, userId } = await join(`rules-leaving-${role}`, role);
      const left = await del(`/api/members/${memberId}`, { cookie });
      expect(left.status).toBe(200);
      await expect(memberExists(memberId)).resolves.toBe(false);
      await expect(audited("member.delete", memberId)).resolves.toStrictEqual([
        { userId, role, left: true },
      ]);
    });

    it("keeps the last owner, who cannot leave either", async () => {
      const ownerMemberId = await env.DB.prepare(
        `SELECT "id" FROM "member" WHERE "organization_id" = ? AND "role" = 'owner'`,
      )
        .bind(organizationId)
        .first<string>("id");
      const left = await del(`/api/members/${ownerMemberId}`, { cookie: owner });
      expect(left.status).toBe(409);
      await expect(memberExists(ownerMemberId ?? "")).resolves.toBe(true);
    });

    it.each(["remove each other", "leave together"] as const)(
      "keeps one owner when two owners %s",
      async (how) => {
        const slug = how === "leave together" ? "leave" : "remove";
        const pair = [
          await join(`rules-${slug}-1`, "owner"),
          await join(`rules-${slug}-2`, "owner"),
        ] as const;
        // Only these two: the organization's own owner steps aside.
        const setOwnerRole = async (role: string) =>
          env.DB.prepare(
            `UPDATE "member" SET "role" = ? WHERE "organization_id" = ? AND "user_id" = (SELECT "id" FROM "user" WHERE "email" = 'rules-owner@example.com')`,
          )
            .bind(role, organizationId)
            .run();
        await setOwnerRole("admin");

        const [first, second] = pair;
        const responses = await Promise.all(
          how === "leave together"
            ? pair.map(async ({ cookie, memberId }) => del(`/api/members/${memberId}`, { cookie }))
            : [
                del(`/api/members/${second.memberId}`, { cookie: first.cookie }),
                del(`/api/members/${first.memberId}`, { cookie: second.cookie }),
              ],
        );

        const { results } = await env.DB.prepare(
          `SELECT "id" FROM "member" WHERE "organization_id" = ? AND "role" = 'owner'`,
        )
          .bind(organizationId)
          .all<{ id: string }>();
        await setOwnerRole("owner");
        await env.DB.prepare(`DELETE FROM "member" WHERE "id" IN (?, ?)`)
          .bind(first.memberId, second.memberId)
          .run();
        expect(results).toHaveLength(1);
        // The other request answered 409, or 401 or 403 when it came after the removal.
        expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
      },
    );

    it("does not call an owner the last one when their removal is sent twice", async () => {
      const { memberId } = await join("rules-twice", "owner");
      const responses = await Promise.all(
        [1, 2, 3].map(async () => del(`/api/members/${memberId}`, { cookie: owner })),
      );
      // One that starts after the removal finds nobody.
      expect(
        responses.map(({ status }) => status).filter((status) => status === 409),
      ).toStrictEqual([]);
      await expect(memberExists(memberId)).resolves.toBe(false);
    });

    it("is recorded once when its answer is lost", async () => {
      const { memberId, userId } = await join("rules-lost", "member");
      const remove = async () => del(`/api/members/${memberId}`, { cookie: owner });
      const first = await withLostReply(callWith('delete from "member"'), remove);
      expect(first.status).toBe(500);
      const second = await remove();
      expect(second.status).toBe(404);
      await expect(audited("member.delete", memberId)).resolves.toStrictEqual([
        { userId, role: "member", left: false },
      ]);
    });

    it("of a robot is recorded once when its answer is lost", async () => {
      const cookie = { cookie: owner };
      const project = await post("/api/projects", { name: "Robots", slug: "robots" }, cookie);
      const { id: projectId } = await project.json();
      const minted = await post(
        "/api/robot-accounts",
        {
          name: "ci",
          projectId,
          role: "developer",
          publicKey: "age1e2erules",
          fingerprint: "SHA256:e2e-rules",
        },
        cookie,
      );
      const { id: robotId } = await minted.json();
      const revoke = async () => del(`/api/robot-accounts/${robotId}`, cookie);
      const first = await withLostReply(callWith('delete from "robot_account"'), revoke);
      expect(first.status).toBe(500);
      const second = await revoke();
      expect(second.status).toBe(404);
      const { results } = await env.DB.prepare(
        `SELECT "action", "project_id", "actor_email" FROM "audit_logs" WHERE "resource_id" = ? ORDER BY "action"`,
      )
        .bind(robotId)
        .all();
      const entry = { project_id: projectId, actor_email: "rules-owner@example.com" };
      expect(results).toStrictEqual([
        { action: "robotAccount.create", ...entry },
        { action: "robotAccount.delete", ...entry },
      ]);
    });

    it("needs the audit log, while a role change only logs an entry that it cannot store", async () => {
      const { memberId } = await join("rules-unaudited", "member");
      await env.DB.prepare(
        `CREATE TRIGGER "rules_audit_fail" BEFORE INSERT ON "audit_logs" BEGIN SELECT RAISE(ABORT, 'unavailable'); END`,
      ).run();
      const logged = vi.spyOn(console, "error").mockReturnValue();

      const changed = await patch(`/api/members/${memberId}`, { role: "admin" }, { cookie: owner });
      const records = logged.mock.calls.map(([line]) => JSON.parse(String(line)));
      const removed = await del(`/api/members/${memberId}`, { cookie: owner });
      logged.mockRestore();
      await env.DB.prepare(`DROP TRIGGER "rules_audit_fail"`).run();

      expect(changed.status).toBe(200);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        message: "Audit entry not stored",
        entry: {
          organizationId,
          actorEmail: "rules-owner@example.com",
          action: "member.role_update",
          resourceId: memberId,
          metadata: JSON.stringify({ from: "member", to: "admin" }),
        },
      });
      expect(removed.status).toBe(500);
      await expect(memberExists(memberId)).resolves.toBe(true);
    });

    it("can be sent again after a failure part of the way", async () => {
      const { memberId } = await join("rules-retry", "member");
      const granted = await env.DB.prepare(
        `INSERT INTO "org_project_member" ("id", "organization_id", "principal_type", "principal_id", "role") VALUES ('rules-grant', ?, 'member', ?, 'developer')`,
      )
        .bind(organizationId, memberId)
        .run();
      expect(granted.success).toBe(true);
      await env.DB.prepare(
        `CREATE TRIGGER "rules_fail" BEFORE DELETE ON "org_project_member" BEGIN SELECT RAISE(ABORT, 'unavailable'); END`,
      ).run();

      const failed = await del(`/api/members/${memberId}`, { cookie: owner });
      expect(failed.status).toBe(500);
      await env.DB.prepare(`DROP TRIGGER "rules_fail"`).run();

      const retried = await del(`/api/members/${memberId}`, { cookie: owner });
      expect(retried.status).toBe(200);
      await expect(memberExists(memberId)).resolves.toBe(false);
    });
  });

  describe("invitations", () => {
    it("refuses the address of a member, in any case", async () => {
      await join("rules-present", "member");
      const res = await post(
        "/api/invitations",
        { email: "Rules-Present@Example.com", role: "member" },
        { cookie: owner },
      );
      expect(res.status).toBe(409);
      const { message } = await res.json();
      expect(message).toContain("is already a member of this organization");
      const row = await env.DB.prepare(
        `SELECT "id" FROM "invitation" WHERE "email" = 'rules-present@example.com'`,
      ).first();
      expect(row).toBeNull();
    });

    it("refuses the address of someone who accepts an older one meanwhile", async () => {
      const email = "rules-overtaken@example.com";
      const invite = async () =>
        post("/api/invitations", { email, role: "member" }, { cookie: owner });
      const older = await invite();
      const { id } = await older.json();
      const { cookie } = await signUp("rules-overtaken");

      const [again, accepted] = await interleave(
        callWith('insert into "invitation"'),
        invite,
        async () => accept(id, cookie),
      );

      expect(accepted.status).toBe(200);
      expect(again.status).toBe(409);
      const { results } = await env.DB.prepare(
        `SELECT "id", "status" FROM "invitation" WHERE "email" = ?`,
      )
        .bind(email)
        .all();
      expect(results).toStrictEqual([{ id, status: "accepted" }]);
    });

    it("inviting again leaves one working link and records the change of role", async () => {
      const email = "rules-invited@example.com";
      const invite = async (role: "admin" | "member") => {
        const res = await post("/api/invitations", { email, role }, { cookie: owner });
        expect(res.status).toBe(201);
        const { id } = await res.json();
        return id as string;
      };
      const first = await invite("admin");
      const second = await invite("member");

      const list = await get("/api/invitations", { cookie: owner });
      const { items } = await list.json<{
        items: { id: string; email: string; status: string }[];
      }>();
      expect(
        items.filter((item) => item.email === email && item.status === "pending"),
      ).toMatchObject([{ id: second }]);
      await expect(audited("invitation.replace", first)).resolves.toStrictEqual([
        { email, from: "admin", to: "member", newInvitationId: second },
      ]);

      const { cookie, userId } = await signUp("rules-invited");
      const oldLink = await accept(first, cookie);
      expect(oldLink.status).toBe(400);
      const newLink = await accept(second, cookie);
      expect(newLink.status).toBe(200);
      const { results } = await env.DB.prepare(
        `SELECT "role" FROM "member" WHERE "organization_id" = ? AND "user_id" = ?`,
      )
        .bind(organizationId, userId)
        .all();
      expect(results).toStrictEqual([{ role: "member" }]);
    });

    describe("with project roles, after an accept that failed", () => {
      const project = async (slug: string) => {
        const res = await post("/api/projects", { name: slug, slug }, { cookie: owner });
        expect(res.status).toBe(201);
        const { id } = await res.json();
        return id as string;
      };
      const invite = async (email: string, projectId: string) => {
        const res = await post(
          "/api/invitations",
          { email, role: "member", projects: [{ projectId, role: "developer" }] },
          { cookie: owner },
        );
        expect(res.status).toBe(201);
        const { id } = await res.json();
        return id as string;
      };
      const stateOf = async (invitationId: string, userId: string) =>
        env.DB.prepare(
          `SELECT (SELECT "status" FROM "invitation" WHERE "id" = ?1) AS "invitation",
             (SELECT group_concat("project_member"."role") FROM "project_member" JOIN "member" ON "member"."id" = "project_member"."principal_id" WHERE "member"."user_id" = ?2) AS "roles"`,
        )
          .bind(invitationId, userId)
          .first();

      it("gives the roles on the next try when the session could not be stored", async () => {
        const invitationId = await invite("rules-kv@example.com", await project("rules-kv"));
        const { cookie, userId } = await signUp("rules-kv");
        const put = vi.spyOn(env.SESSION_KV, "put").mockRejectedValue(new Error("KV unavailable"));
        const failed = await accept(invitationId, cookie);
        put.mockRestore();
        expect(failed.status).toBe(500);
        await expect(stateOf(invitationId, userId)).resolves.toStrictEqual({
          invitation: "pending",
          roles: null,
        });

        await accept(invitationId, cookie);

        await expect(stateOf(invitationId, userId)).resolves.toStrictEqual({
          invitation: "accepted",
          roles: "developer",
        });
      });

      it("gives the roles on the next try when they could not be stored", async () => {
        const invitationId = await invite("rules-d1@example.com", await project("rules-d1"));
        const { cookie, userId } = await signUp("rules-d1");
        await env.DB.prepare(
          `CREATE TRIGGER "rules_grant_fail" BEFORE INSERT ON "project_member" BEGIN SELECT RAISE(ABORT, 'unavailable'); END`,
        ).run();
        const failed = await accept(invitationId, cookie);
        await env.DB.prepare(`DROP TRIGGER "rules_grant_fail"`).run();
        expect(failed.status).toBe(500);

        await accept(invitationId, cookie);

        await expect(stateOf(invitationId, userId)).resolves.toStrictEqual({
          invitation: "accepted",
          roles: "developer",
        });
      });

      it("never lowers a role the member got in the meantime", async () => {
        const projectId = await project("rules-raise");
        const { cookie, memberId, userId } = await join("rules-raise", "member");
        const invitationId = "rules-raise-invitation";
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO "project_member" ("id", "organization_id", "project_id", "principal_type", "principal_id", "role") VALUES ('rules-raise-role', ?, ?, 'member', ?, 'maintainer')`,
          ).bind(organizationId, projectId, memberId),
          env.DB.prepare(
            `INSERT INTO "invitation" ("id", "organization_id", "email", "role", "status", "expires_at", "inviter_id", "created_at") VALUES (?, ?, 'rules-raise@example.com', 'member', 'pending', ?, ?, ?)`,
          ).bind(
            invitationId,
            organizationId,
            new Date(Date.now() + 86_400_000).toISOString(),
            userId,
            new Date().toISOString(),
          ),
          env.DB.prepare(
            `INSERT INTO "invitation_project_grant" ("invitation_id", "organization_id", "project_id", "role") VALUES (?, ?, ?, 'reporter')`,
          ).bind(invitationId, organizationId, projectId),
        ]);

        const res = await accept(invitationId, cookie);

        expect(res.status).toBe(409);
        await expect(stateOf(invitationId, userId)).resolves.toStrictEqual({
          invitation: "accepted",
          roles: "maintainer",
        });
      });
    });

    it("a member cannot accept an invitation that is still open", async () => {
      const { cookie, userId } = await join("rules-joined", "member");
      await env.DB.prepare(
        `INSERT INTO "invitation" ("id", "organization_id", "email", "role", "status", "expires_at", "inviter_id", "created_at") VALUES ('rules-open', ?, 'rules-joined@example.com', 'admin', 'pending', ?, ?, ?)`,
      )
        .bind(
          organizationId,
          new Date(Date.now() + 86_400_000).toISOString(),
          userId,
          new Date().toISOString(),
        )
        .run();

      const res = await accept("rules-open", cookie);
      expect(res.status).toBe(409);
      await expect(res.json()).resolves.toMatchObject({
        code: "ALREADY_A_MEMBER",
        message: "You are already a member of this organization.",
        organizationId,
      });
      const { results } = await env.DB.prepare(
        `SELECT "role" FROM "member" WHERE "organization_id" = ? AND "user_id" = ?`,
      )
        .bind(organizationId, userId)
        .all();
      expect(results).toStrictEqual([{ role: "member" }]);
    });
  });
});
