import { env } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { parseCookies, post } = setupE2EWorker();

const create = async (slug: string, cookie: string) =>
  post("/api/auth/organization/create", { name: slug, slug }, { cookie });

const stored = async (slug: string) =>
  env.DB.prepare(
    `SELECT (SELECT "role" FROM "member" WHERE "organization_id" = "o"."id") AS "member",
       (SELECT "environment" FROM "protected_environment" WHERE "organization_id" = "o"."id") AS "protected"
     FROM "organization" AS "o" WHERE "slug" = ?`,
  )
    .bind(slug)
    .first();

describe("creating an organization", () => {
  let cookie: string;

  beforeAll(async () => {
    const signedUp = await post("/api/auth/sign-up/email", {
      name: "Creator",
      email: "org-create@example.com",
      password: "SecureP@ss123",
    });
    expect(signedUp.status).toBe(200);
    cookie = parseCookies(signedUp);
  });

  it("gives it an owner and protects production", async () => {
    const response = await create("org-create-plain", cookie);
    expect(response.status).toBe(200);
    await expect(stored("org-create-plain")).resolves.toStrictEqual({
      member: "owner",
      protected: "production",
    });
  });

  it("leaves nothing when production cannot be protected, so it can be sent again", async () => {
    await env.DB.prepare(
      `CREATE TRIGGER "org_create_fail" BEFORE INSERT ON "protected_environment" BEGIN SELECT RAISE(ABORT, 'unavailable'); END`,
    ).run();
    const failed = await create("org-create-retry", cookie);
    await env.DB.prepare(`DROP TRIGGER "org_create_fail"`).run();
    expect(failed.status).toBe(500);
    await expect(stored("org-create-retry")).resolves.toBeNull();

    const again = await create("org-create-retry", cookie);
    expect(again.status).toBe(200);
    await expect(stored("org-create-retry")).resolves.toStrictEqual({
      member: "owner",
      protected: "production",
    });
  });

  it("has production protected before it has an owner", async () => {
    await env.DB.prepare(
      `CREATE TRIGGER "org_create_order" AFTER INSERT ON "member" WHEN NOT EXISTS (SELECT 1 FROM "protected_environment" WHERE "organization_id" = NEW."organization_id") BEGIN SELECT RAISE(ABORT, 'unprotected'); END`,
    ).run();
    const response = await create("org-create-order", cookie);
    await env.DB.prepare(`DROP TRIGGER "org_create_order"`).run();
    expect(response.status).toBe(200);
  });
});
