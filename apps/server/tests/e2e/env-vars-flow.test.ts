import { env } from "cloudflare:workers";

import { MAX_VARS_PER_PROJECT } from "../../src/handlers/env-vars-helpers";
import { credentialEnvelope } from "../helpers/credential-envelope";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, parseCookies, patch, post } = setupE2EWorker();

// Env-value writes from a cookie session require a WebAuthn step-up
// (assert-web-env-step-up). The passkey plugin is off in this env, so mark every
// live session as stepped-up directly in D1 — the equivalent of having just
// verified. `passkey-step-up-flow.test.ts` runs the real ceremony.
const seedStepUp = async (cookie: string) => {
  const sessionRes = await get("/api/auth/get-session", { cookie });
  expect(sessionRes.status).toBe(200);
  const session = await sessionRes.json();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO "passkey_step_up" ("session_id", "user_id", "verified_at")
     VALUES (?, ?, ?)`,
  )
    .bind(session.session.id, session.user.id, new Date().toISOString())
    .run();
};

// Values are end-to-end encrypted: the server stores opaque sealed envelopes and
// never sees plaintext. These e2e tests use placeholder envelopes (random base64)
// and assert on the public metadata the server echoes back — the real
// seal/decrypt round-trip is covered by the CLI unit tests against
// `@better-update/credentials-crypto`. No vault is bootstrapped, so
// `assertVaultVersionCurrent` is a no-op and any vaultVersion is accepted.
describe("Environment variables API flow (E2E encrypted)", () => {
  const state = {
    cookies: "",
    organizationId: "",
    projectId: "",
    globalVarId: "",
    sensitiveVarId: "",
    overrideVarId: "",
  };

  it("registers a new user", async () => {
    const response = await post("/api/auth/sign-up/email", {
      name: "Env Var User",
      email: "env-vars-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(response.status).toBe(200);
    state.cookies = parseCookies(response);
    expect(state.cookies).toMatch(/./u);
  });

  it("creates an organization", async () => {
    const response = await post(
      "/api/auth/organization/create",
      { name: "Env Var Org", slug: "env-var-org" },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    state.organizationId = body.id;
    state.cookies = parseCookies(response) || state.cookies;
  });

  it("sets the organization as active", async () => {
    const response = await post(
      "/api/auth/organization/set-active",
      { organizationId: state.organizationId },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    state.cookies = parseCookies(response) || state.cookies;
    await seedStepUp(state.cookies);
  });

  it("creates a project", async () => {
    const response = await post(
      "/api/projects",
      { name: "Env Project", slug: "env-app" },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    state.projectId = body.id;
  });

  it("creates a global env var (no plaintext value in the response)", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "global",
        environment: "production",
        key: "EXPO_PUBLIC_API_URL",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    state.globalVarId = body.id;
    expect(body.scope).toBe("global");
    expect(body.projectId).toBeNull();
    expect(body.environment).toBe("production");
    expect(body.value).toBeUndefined();
    expect(body.currentRevisionId).toMatch(/./u);
    expect(body.revisionNumber).toBe(1);
    expect(body.revisionCount).toBe(1);
  });

  it("rejects a global env var with a projectId", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "global",
        projectId: state.projectId,
        environment: "production",
        key: "BAD_GLOBAL",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(400);
  });

  it("creates a project sensitive env var", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "project",
        projectId: state.projectId,
        environment: "production",
        key: "SENTRY_AUTH_TOKEN",
        visibility: "sensitive",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    state.sensitiveVarId = body.id;
    expect(body.visibility).toBe("sensitive");
    expect(body.environment).toBe("production");
    expect(body.value).toBeUndefined();
  });

  it("creates a project env var that overrides a global one", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "project",
        projectId: state.projectId,
        environment: "production",
        key: "EXPO_PUBLIC_API_URL",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    state.overrideVarId = body.id;
    expect(body.scope).toBe("project");
  });

  it("rejects a duplicate project key in the same environment", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "project",
        projectId: state.projectId,
        environment: "production",
        key: "EXPO_PUBLIC_API_URL",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(409);
  });

  it("rejects an unknown visibility tier", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "project",
        projectId: state.projectId,
        environment: "production",
        key: "OLD_SECRET",
        visibility: "secret",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(400);
  });

  it("rejects an invalid key format", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "project",
        projectId: state.projectId,
        environment: "production",
        key: "lower_case",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(400);
  });

  it("rejects a reserved key", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "project",
        projectId: state.projectId,
        environment: "production",
        key: "PATH",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(400);
  });

  it("rejects a project-scoped create without a projectId", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "project",
        environment: "production",
        key: "NO_PROJECT_ID",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(400);
  });

  it("lists project env vars merged with global override resolution", async () => {
    const response = await get(`/api/env-vars?projectId=${state.projectId}&scope=all`, {
      cookie: state.cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    const byKey = new Map(body.items.map((item: { key: string }) => [item.key, item]));
    expect(byKey.size).toBe(2);

    const apiUrl = byKey.get("EXPO_PUBLIC_API_URL") as {
      scope: string;
      overridesGlobal?: boolean;
      value?: unknown;
    };
    expect(apiUrl.scope).toBe("project");
    expect(apiUrl.overridesGlobal).toBe(true);
    expect(apiUrl.value).toBeUndefined();

    const sentry = byKey.get("SENTRY_AUTH_TOKEN") as { scope: string };
    expect(sentry.scope).toBe("project");
  });

  it("filters by search", async () => {
    const response = await get(
      `/api/env-vars?projectId=${state.projectId}&scope=project&search=sentry`,
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items.map((item: { key: string }) => item.key)).toStrictEqual([
      "SENTRY_AUTH_TOKEN",
    ]);
  });

  it("lists global env vars from org scope", async () => {
    const response = await get(`/api/env-vars?scope=global`, { cookie: state.cookies });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].key).toBe("EXPO_PUBLIC_API_URL");
    expect(body.items[0].scope).toBe("global");
  });

  it("gets a single env var's metadata by id (no value)", async () => {
    const response = await get(`/api/env-vars/${state.sensitiveVarId}`, {
      cookie: state.cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.id).toBe(state.sensitiveVarId);
    expect(body.key).toBe("SENTRY_AUTH_TOKEN");
    expect(body.scope).toBe("project");
    expect(body.currentRevisionId).toMatch(/./u);
    expect(body.value).toBeUndefined();
  });

  // `env-vars-step-up.test.ts` covers that this needs no step-up.
  it("sets non-secret documentation without a vault", async () => {
    const response = await post(
      "/api/env-vars/description",
      {
        scope: "project",
        projectId: state.projectId,
        key: "SENTRY_AUTH_TOKEN",
        label: "Sentry auth token",
        description: "Used by the release upload step.",
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      scope: "project",
      key: "SENTRY_AUTH_TOKEN",
      label: "Sentry auth token",
      description: "Used by the release upload step.",
    });
  });

  it("echoes the documentation on the variable's metadata", async () => {
    const response = await get(`/api/env-vars/${state.sensitiveVarId}`, { cookie: state.cookies });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.label).toBe("Sentry auth token");
    expect(body.description).toBe("Used by the release upload step.");
  });

  it("merges a partial documentation update and clears with null", async () => {
    const response = await post(
      "/api/env-vars/description",
      { scope: "project", projectId: state.projectId, key: "SENTRY_AUTH_TOKEN", label: null },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    // label cleared, description left untouched
    expect(body.label).toBeNull();
    expect(body.description).toBe("Used by the release upload step.");
  });

  it("rejects documenting a variable that does not exist", async () => {
    const response = await post(
      "/api/env-vars/description",
      { scope: "project", projectId: state.projectId, key: "NOPE_MISSING", label: "x" },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(400);
  });

  it("updating the value appends a revision", async () => {
    const response = await patch(
      `/api/env-vars/${state.sensitiveVarId}`,
      { value: credentialEnvelope() },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.revisionNumber).toBe(2);
    expect(body.revisionCount).toBe(2);
    expect(body.value).toBeUndefined();
  });

  it("lists the value history newest-first", async () => {
    const response = await get(`/api/env-vars/${state.sensitiveVarId}/revisions`, {
      cookie: state.cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items).toHaveLength(2);
    expect(body.items.map((item: { revisionNumber: number }) => item.revisionNumber)).toStrictEqual(
      [2, 1],
    );
    expect(body.items[0].isCurrent).toBe(true);
    expect(body.items[1].isCurrent).toBe(false);
    // Metadata only — never the ciphertext.
    expect(body.items[0].ciphertext).toBeUndefined();
  });

  it("rolls back to an earlier revision", async () => {
    const history = await get(`/api/env-vars/${state.sensitiveVarId}/revisions`, {
      cookie: state.cookies,
    });
    const historyBody = await history.json();
    const items = historyBody.items as { id: string; revisionNumber: number }[];
    const first = items.find((item) => item.revisionNumber === 1);
    expect(first).toBeDefined();

    const response = await post(
      `/api/env-vars/${state.sensitiveVarId}/rollback`,
      { toRevisionId: first?.id },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.currentRevisionId).toBe(first?.id);
  });

  it("rejects rolling back to a revision that is not this variable's", async () => {
    const response = await post(
      `/api/env-vars/${state.sensitiveVarId}/rollback`,
      { toRevisionId: crypto.randomUUID() },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(404);
  });

  it("updates visibility without adding a revision", async () => {
    const response = await patch(
      `/api/env-vars/${state.sensitiveVarId}`,
      { visibility: "plaintext" },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.visibility).toBe("plaintext");
    expect(body.revisionCount).toBe(2);
  });

  it("rejects an update with neither a value nor a visibility", async () => {
    const response = await patch(
      `/api/env-vars/${state.sensitiveVarId}`,
      {},
      { cookie: state.cookies },
    );
    expect(response.status).toBe(400);
  });

  it("updates the value and visibility together in one revision", async () => {
    const response = await patch(
      `/api/env-vars/${state.sensitiveVarId}`,
      { value: credentialEnvelope(), visibility: "sensitive" },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.revisionNumber).toBe(3);
    expect(body.revisionCount).toBe(3);
    expect(body.visibility).toBe("sensitive");
  });

  it("returns 404 when updating a non-existent env var", async () => {
    const response = await patch(
      `/api/env-vars/${crypto.randomUUID()}`,
      { visibility: "plaintext" },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(404);
  });

  it("bulk imports pre-sealed entries with per-environment fan-out", async () => {
    const response = await post(
      "/api/env-vars/bulk-import",
      {
        scope: "project",
        projectId: state.projectId,
        entries: [
          {
            key: "APP_TOKEN",
            environment: "development",
            visibility: "sensitive",
            value: credentialEnvelope(),
          },
          // duplicate (key, environment) — last wins, counts as skipped
          {
            key: "APP_TOKEN",
            environment: "development",
            visibility: "sensitive",
            value: credentialEnvelope(),
          },
          {
            key: "APP_TOKEN",
            environment: "production",
            visibility: "sensitive",
            value: credentialEnvelope(),
          },
          {
            key: "EXPO_PUBLIC_WEB_URL",
            environment: "development",
            visibility: "plaintext",
            value: credentialEnvelope(),
          },
          {
            key: "EXPO_PUBLIC_WEB_URL",
            environment: "production",
            visibility: "plaintext",
            value: credentialEnvelope(),
          },
        ],
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ created: 4, updated: 0, skipped: 1 });
  });

  it("re-importing an existing (key, environment) counts as an update", async () => {
    const response = await post(
      "/api/env-vars/bulk-import",
      {
        scope: "project",
        projectId: state.projectId,
        entries: [
          // APP_TOKEN/development already exists from the prior import → updated.
          {
            key: "APP_TOKEN",
            environment: "development",
            visibility: "sensitive",
            value: credentialEnvelope(),
          },
          // Brand-new (key, environment) → created.
          {
            key: "BULK_NEW_KEY",
            environment: "development",
            visibility: "plaintext",
            value: credentialEnvelope(),
          },
        ],
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ created: 1, updated: 1, skipped: 0 });
  });

  it("filters by environment", async () => {
    const keysIn = async (environments: string) => {
      const response = await get(
        `/api/env-vars?projectId=${state.projectId}&scope=project&environments=${environments}`,
        { cookie: state.cookies },
      );
      expect(response.status).toBe(200);
      const { items } = await response.json<{ items: { key: string; environment: string }[] }>();
      return items.map((item) => `${item.environment} ${item.key}`);
    };
    const production = [
      "production APP_TOKEN",
      "production EXPO_PUBLIC_API_URL",
      "production EXPO_PUBLIC_WEB_URL",
      "production SENTRY_AUTH_TOKEN",
    ];
    const development = [
      "development APP_TOKEN",
      "development BULK_NEW_KEY",
      "development EXPO_PUBLIC_WEB_URL",
    ];

    await expect(keysIn("production")).resolves.toStrictEqual(production);
    await expect(keysIn("development")).resolves.toStrictEqual(development);
    const both = await keysIn("development,production");
    expect(new Set(both)).toStrictEqual(new Set([...development, ...production]));
  });

  it("bulk imports global-scoped entries", async () => {
    const response = await post(
      "/api/env-vars/bulk-import",
      {
        scope: "global",
        entries: [
          {
            key: "GLOBAL_BULK_A",
            environment: "development",
            visibility: "plaintext",
            value: credentialEnvelope(),
          },
          {
            key: "GLOBAL_BULK_B",
            environment: "development",
            visibility: "sensitive",
            value: credentialEnvelope(),
          },
        ],
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ created: 2, updated: 0, skipped: 0 });
  });

  it("rejects export from a browser cookie session", async () => {
    const response = await get(
      `/api/env-vars/export?projectId=${state.projectId}&environment=production`,
      { cookie: state.cookies },
    );
    expect(response.status).toBe(403);
  });

  it("exports with a CLI session token (bearer transport)", async () => {
    const generated = await get("/api/auth/one-time-token/generate", { cookie: state.cookies });
    expect(generated.status).toBe(200);
    const { token } = await generated.json();

    const verified = await post("/api/auth/one-time-token/verify", { token });
    expect(verified.status).toBe(200);
    const sessionToken = verified.headers.get("set-auth-token");
    expect(sessionToken).toMatch(/./u);

    const response = await get(
      `/api/env-vars/export?projectId=${state.projectId}&environment=production`,
      { authorization: `Bearer ${sessionToken}` },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.environment).toBe("production");
    expect(body.items.length).toBeGreaterThan(0);
  });

  it("deletes a project env var", async () => {
    const response = await del(`/api/env-vars/${state.overrideVarId}`, {
      cookie: state.cookies,
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ id: state.overrideVarId });
  });

  it("returns 404 for deleted env vars", async () => {
    const response = await get(`/api/env-vars/${state.overrideVarId}`, {
      cookie: state.cookies,
    });
    expect(response.status).toBe(404);
  });

  it("deletes a global env var", async () => {
    const response = await del(`/api/env-vars/${state.globalVarId}`, {
      cookie: state.cookies,
    });
    expect(response.status).toBe(200);
  });

  it("enforces the per-project variable limit", async () => {
    // A dedicated project so the limit check doesn't pollute the shared fixtures.
    const projectResponse = await post(
      "/api/projects",
      { name: "Env Limit Project", slug: "env-limit-app" },
      { cookie: state.cookies },
    );
    expect(projectResponse.status).toBe(201);
    const { id: limitProjectId } = await projectResponse.json<{ id: string }>();

    await env.DB.prepare(
      `WITH RECURSIVE "seq"("n") AS (SELECT 1 UNION ALL SELECT "n" + 1 FROM "seq" WHERE "n" < ?)
       INSERT INTO "env_vars" ("id", "organization_id", "project_id", "scope", "environment", "key", "visibility")
       SELECT ? || "n", ?, ?, 'project', 'development', 'LIMIT_KEY_' || "n", 'plaintext' FROM "seq"`,
    )
      .bind(MAX_VARS_PER_PROJECT - 1, limitProjectId, state.organizationId, limitProjectId)
      .run();
    const importKeys = async (...keys: readonly string[]) =>
      post(
        "/api/env-vars/bulk-import",
        {
          scope: "project",
          projectId: limitProjectId,
          entries: keys.map((key) => ({
            key,
            environment: "development",
            visibility: "plaintext",
            value: credentialEnvelope(),
          })),
        },
        { cookie: state.cookies },
      );
    const expectOverLimit = async (...keys: readonly string[]) => {
      const response = await importKeys(...keys);
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        message: `Import would exceed the ${MAX_VARS_PER_PROJECT} variable limit`,
      });
    };

    // One slot is free, and the keys sort last, past any page of the list.
    await expectOverLimit("Z_NEW_A", "Z_NEW_B");
    const lastSlot = await importKeys("Z_NEW_A", "LIMIT_KEY_1");
    expect(lastSlot.status).toBe(200);
    await expect(lastSlot.json()).resolves.toStrictEqual({ created: 1, updated: 1, skipped: 0 });

    // Full: a new variable is refused, a new value for a stored one is not.
    await expectOverLimit("Z_NEW_A", "Z_NEW_B");
    const updateOnly = await importKeys("Z_NEW_A", "LIMIT_KEY_4999");
    expect(updateOnly.status).toBe(200);
    await expect(updateOnly.json()).resolves.toStrictEqual({ created: 0, updated: 2, skipped: 0 });
  });

  // ── User-defined environments ───────────────────────────────────

  it("rejects an env var for an unknown environment (400)", async () => {
    const response = await post(
      "/api/env-vars",
      {
        scope: "global",
        environment: "ghost",
        key: "GHOST_VAR",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(400);
  });

  it("accepts an env var bound to a user-defined environment", async () => {
    const created = await post("/api/environments", { name: "qa" }, { cookie: state.cookies });
    expect(created.status).toBe(201);

    const response = await post(
      "/api/env-vars",
      {
        scope: "project",
        projectId: state.projectId,
        environment: "qa",
        key: "QA_ONLY",
        visibility: "plaintext",
        value: credentialEnvelope(),
      },
      { cookie: state.cookies },
    );
    expect(response.status).toBe(201);
    const responseBody = await response.json();
    expect(responseBody.environment).toBe("qa");
  });

  it("rejects deleting an environment that still has bound variables (409)", async () => {
    const response = await del("/api/environments/qa", { cookie: state.cookies });
    expect(response.status).toBe(409);
  });
});
