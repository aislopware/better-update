import { setupE2EWorker } from "../helpers/e2e-worker-pool";
import { seedD1 } from "../helpers/seed-d1";

const { del, get, parseCookies, patch, post, put } = setupE2EWorker();

// ── Environments API E2E ─────────────────────────────────────────
// Environments are org-scoped: three virtual built-ins (development/preview/
// production) plus user-defined rows. Built-ins cannot be renamed or deleted.

describe("Environments API flow", () => {
  let cookies: string;
  let organizationId: string;

  it("registers a new user", async () => {
    const response = await post("/api/auth/sign-up/email", {
      name: "Env E2E User",
      email: "environments-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(response.status).toBe(200);
    cookies = parseCookies(response);
    expect(cookies).toMatch(/./u);
  });

  it("creates an organization", async () => {
    const response = await post(
      "/api/auth/organization/create",
      { name: "Env Org", slug: "env-org" },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    ({ id: organizationId } = await response.json());
    cookies = parseCookies(response) || cookies;
  });

  it("sets the organization as active", async () => {
    const response = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    cookies = parseCookies(response) || cookies;
  });

  // ── Built-ins ───────────────────────────────────────────────────

  it("lists the three built-in environments", async () => {
    const response = await get("/api/environments", { cookie: cookies });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items.map((environment: { name: string }) => environment.name)).toStrictEqual([
      "development",
      "preview",
      "production",
    ]);
    expect(body.items.every((environment: { isBuiltin: boolean }) => environment.isBuiltin)).toBe(
      true,
    );
  });

  // ── Create ──────────────────────────────────────────────────────

  it("creates a user-defined environment", async () => {
    const response = await post("/api/environments", { name: "staging" }, { cookie: cookies });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.name).toBe("staging");
    expect(body.isBuiltin).toBe(false);
  });

  it("lists built-ins plus the new environment", async () => {
    const response = await get("/api/environments", { cookie: cookies });
    const body = await response.json();
    expect(body.items.map((environment: { name: string }) => environment.name)).toStrictEqual([
      "development",
      "preview",
      "production",
      "staging",
    ]);
  });

  it("rejects creating an environment with a built-in name (409)", async () => {
    const response = await post("/api/environments", { name: "production" }, { cookie: cookies });
    expect(response.status).toBe(409);
  });

  it("rejects creating a duplicate environment (409)", async () => {
    const response = await post("/api/environments", { name: "staging" }, { cookie: cookies });
    expect(response.status).toBe(409);
  });

  it("rejects an invalid environment name (4xx)", async () => {
    const response = await post("/api/environments", { name: "Staging!" }, { cookie: cookies });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  // ── Rename ──────────────────────────────────────────────────────

  it("renames a user-defined environment", async () => {
    const response = await patch("/api/environments/staging", { name: "qa" }, { cookie: cookies });
    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody.name).toBe("qa");
  });

  it("keeps protection across a rename", async () => {
    const protectedRes = await put("/api/environments/qa/protection", {}, { cookie: cookies });
    expect(protectedRes.status).toBe(200);

    const renamed = await patch("/api/environments/qa", { name: "uat" }, { cookie: cookies });
    expect(renamed.status).toBe(200);
    await expect(renamed.json()).resolves.toMatchObject({ name: "uat", protected: true });

    const back = await patch("/api/environments/uat", { name: "qa" }, { cookie: cookies });
    expect(back.status).toBe(200);
  });

  it("refuses a rename while variables use the environment (409)", async () => {
    await seedD1(`
      INSERT INTO "env_vars" ("id", "organization_id", "project_id", "scope", "environment", "key", "visibility")
        VALUES ('env-flow-var', '${organizationId}', NULL, 'global', 'qa', 'API_URL', 'plaintext');
    `);
    const refused = await patch("/api/environments/qa", { name: "uat" }, { cookie: cookies });
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({
      message: expect.stringContaining('Cannot rename environment "qa" while 1 variable(s) use it'),
    });
    await seedD1(`DELETE FROM "env_vars" WHERE "id" = 'env-flow-var';`);
  });

  it("rejects renaming a built-in environment (409)", async () => {
    const response = await patch(
      "/api/environments/production",
      { name: "prod" },
      { cookie: cookies },
    );
    expect(response.status).toBe(409);
  });

  // ── Delete ──────────────────────────────────────────────────────

  it("rejects deleting a built-in environment (409)", async () => {
    const response = await del("/api/environments/production", { cookie: cookies });
    expect(response.status).toBe(409);
  });

  it("deletes a user-defined environment with no bound variables", async () => {
    const response = await del("/api/environments/qa", { cookie: cookies });
    expect(response.status).toBe(200);
    const responseBody2 = await response.json();
    expect(responseBody2.deleted).toBe(1);
  });

  it("rejects deleting a non-existent environment (404)", async () => {
    const response = await del("/api/environments/qa", { cookie: cookies });
    expect(response.status).toBe(404);
  });
});
