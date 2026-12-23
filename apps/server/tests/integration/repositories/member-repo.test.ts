import { env } from "cloudflare:workers";
import { Effect } from "effect";

import { MemberRepo, MemberRepoLive } from "../../../src/repositories/member-repo";
import { auditEntryFor } from "../../helpers/audit-entry";
import { runWithLayerAndEnv } from "../../helpers/runtime";

// ── Helpers ───────────────────────────────────────────────────────

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, MemberRepo>) =>
  runWithLayerAndEnv(effect, MemberRepoLive, env);

const withRepo = async <Ret, Err>(use: (repo: MemberRepo["Service"]) => Effect.Effect<Ret, Err>) =>
  run(
    Effect.gen(function* () {
      const repo = yield* MemberRepo;
      return yield* use(repo);
    }),
  );

const insertOrg = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, `Org ${id}`, `${id}-slug`, "2026-01-01T00:00:00Z")
    .run();

const insertUser = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES (?, ?, ?, 1, ?, ?)`,
  )
    .bind(id, `User ${id}`, `${id}@example.com`, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z")
    .run();

const insertMember = async (params: {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly role: string;
}) =>
  env.DB.prepare(
    `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(params.id, params.organizationId, params.userId, params.role, "2026-01-01T00:00:00Z")
    .run();

// ── Fixtures: two orgs, each with an owner; org A also has a plain member ─

const ORG_A = "org-member-a";
const ORG_B = "org-member-b";

beforeAll(async () => {
  await insertOrg(ORG_A);
  await insertOrg(ORG_B);
  await insertUser("u-a-owner");
  await insertUser("u-a-member");
  await insertUser("u-b-owner");
  await insertMember({
    id: "m-a-owner",
    organizationId: ORG_A,
    userId: "u-a-owner",
    role: "owner",
  });
  await insertMember({
    id: "m-a-member",
    organizationId: ORG_A,
    userId: "u-a-member",
    role: "member",
  });
  await insertMember({
    id: "m-b-owner",
    organizationId: ORG_B,
    userId: "u-b-owner",
    role: "owner",
  });
});

// ── Tests: org-scoping is the safety property the remove-member guard relies on ─

describe("MemberRepo — D1 integration", () => {
  it("releaseOwner takes the role while THIS org has another owner, never from the last", async () => {
    const release = async (id: string, organizationId = ORG_A) =>
      withRepo((repo) => repo.releaseOwner({ id, organizationId }));
    const ownersOfA = async () => {
      const { results } = await env.DB.prepare(
        `SELECT "id" FROM "member" WHERE "organization_id" = ? AND "role" = 'owner'`,
      )
        .bind(ORG_A)
        .all<{ id: string }>();
      return results.map((row) => row.id);
    };

    // The owner of org B does not count here.
    await expect(release("m-a-owner")).resolves.toBe(false);
    await insertUser("u-a-second");
    await insertMember({
      id: "m-a-second",
      organizationId: ORG_A,
      userId: "u-a-second",
      role: "owner",
    });
    await expect(release("m-a-second", ORG_B)).resolves.toBe(false);
    await expect(release("m-a-member")).resolves.toBe(false);

    const both = await Promise.all([release("m-a-second"), release("m-a-owner")]);
    expect(both.filter(Boolean)).toHaveLength(1);
    await expect(ownersOfA()).resolves.toHaveLength(1);

    await env.DB.prepare(`UPDATE "member" SET "role" = 'owner' WHERE "id" = 'm-a-owner'`).run();
  });

  it("findInOrg returns the member in its own org but NULL across orgs", async () => {
    const inOwnOrg = await withRepo((repo) =>
      repo.findInOrg({ id: "m-a-owner", organizationId: ORG_A }),
    );
    expect(inOwnOrg?.role).toBe("owner");

    // The same member id, queried under a DIFFERENT org, must not leak.
    const crossOrg = await withRepo((repo) =>
      repo.findInOrg({ id: "m-a-owner", organizationId: ORG_B }),
    );
    expect(crossOrg).toBeNull();
  });

  it("remove is org-scoped and takes the project roles along", async () => {
    await env.DB.batch(
      [
        `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES ('mr-project', '${ORG_A}', 'App', 'app', '2026-01-01T00:00:00Z')`,
        `INSERT INTO "project_member" ("id", "organization_id", "project_id", "principal_type", "principal_id", "role") VALUES ('mr-pm', '${ORG_A}', 'mr-project', 'member', 'm-a-member', 'developer')`,
        `INSERT INTO "org_project_member" ("id", "organization_id", "principal_type", "principal_id", "role") VALUES ('mr-opm', '${ORG_A}', 'member', 'm-a-member', 'reporter')`,
      ].map((statement) => env.DB.prepare(statement)),
    );
    const roles = async () =>
      env.DB.prepare(
        `SELECT (SELECT COUNT(*) FROM "project_member" WHERE "principal_id" = 'm-a-member') + (SELECT COUNT(*) FROM "org_project_member" WHERE "principal_id" = 'm-a-member') AS "total"`,
      ).first<number>("total");

    const audits = async () =>
      env.DB.prepare(
        `SELECT COUNT(*) AS "total" FROM "audit_logs" WHERE "resource_id" = 'm-a-member'`,
      ).first<number>("total");
    const remove = async (organizationId: string) =>
      withRepo((repo) =>
        repo.remove({
          id: "m-a-member",
          organizationId,
          audit: auditEntryFor(organizationId, {
            action: "member.delete",
            resourceType: "member",
            resourceId: "m-a-member",
          }),
        }),
      );

    // Wrong org → no-op, row survives.
    const wrongOrg = await remove(ORG_B);
    expect(wrongOrg).toBe(false);
    const survived = await withRepo((repo) =>
      repo.findInOrg({ id: "m-a-member", organizationId: ORG_A }),
    );
    expect(survived).not.toBeNull();
    await expect(roles()).resolves.toBe(2);
    await expect(audits()).resolves.toBe(0);

    // Correct org → removed.
    const removed = await remove(ORG_A);
    expect(removed).toBe(true);
    const gone = await withRepo((repo) =>
      repo.findInOrg({ id: "m-a-member", organizationId: ORG_A }),
    );
    expect(gone).toBeNull();
    await expect(roles()).resolves.toBe(0);
    await expect(audits()).resolves.toBe(1);
  });
});
