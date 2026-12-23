import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";

import worker from "../../src";
import { createAuth } from "../../src/auth";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";
import { incomingRequest } from "../helpers/incoming-request";

const { get, parseCookies, post } = setupE2EWorker();

const signUp = async (slug: string, headers?: Record<string, string>) => {
  const response = await post(
    "/api/auth/sign-up/email",
    { name: slug, email: `${slug}@example.com`, password: "SecureP@ss123" },
    headers,
  );
  expect(response.status).toBe(200);
  const { user } = await response.json();
  return { cookie: parseCookies(response), userId: user.id as string };
};

describe("session resolution", () => {
  it("records the address Cloudflare reports, not the one the client claims", async () => {
    const { cookie } = await signUp("client-ip", {
      "cf-connecting-ip": "203.0.113.7",
      "x-forwarded-for": "198.51.100.1, 203.0.113.7",
    });

    const response = await get("/api/auth/list-sessions", { cookie });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject([{ ipAddress: "203.0.113.7" }]);
  });

  it("answers 403, not 401, to a login without an active organization", async () => {
    const { cookie } = await signUp("no-organization");

    const response = await get("/api/projects", { cookie });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      message: "No active organization selected",
    });
  });

  it("shuts out a member removed while the session is alive", async () => {
    const { cookie, userId } = await signUp("removed-member");
    const created = await post(
      "/api/auth/organization/create",
      { name: "Removed Member", slug: "removed-member" },
      { cookie },
    );
    expect(created.status).toBe(200);
    const { id: organizationId } = await created.json();
    const activated = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie },
    );
    expect(activated.status).toBe(200);
    const headers = { cookie: parseCookies(activated) };
    const before = await get("/api/projects", headers);
    expect(before.status).toBe(200);

    await env.DB.prepare(`DELETE FROM "member" WHERE "user_id" = ?`).bind(userId).run();

    const api = await get("/api/projects", headers);
    expect(api.status).toBe(403);
    await expect(api.json()).resolves.toMatchObject({
      message: "Not a member of the active organization",
    });

    const artifact = await get("/api/builds/missing-build/artifact", headers);
    expect(artifact.status).toBe(403);
    await expect(artifact.json()).resolves.toMatchObject({
      message: "Not a member of the active organization",
    });
  });
});

const SESSION_TOKEN = "__Secure-better-auth.session_token=";
const DAY_MS = 24 * 60 * 60 * 1000;

/** `session_token` alone, as once the five-minute cache cookie has run out. */
const signUpWithOrganization = async (slug: string) => {
  const { cookie, userId } = await signUp(slug);
  const sessionToken = cookie.split("; ").find((pair) => pair.startsWith(SESSION_TOKEN)) ?? "";
  const created = await post(
    "/api/auth/organization/create",
    { name: slug, slug },
    { cookie: sessionToken },
  );
  expect(created.status).toBe(200);
  const { id: organizationId } = await created.json();
  const [key = ""] = decodeURIComponent(sessionToken.slice(SESSION_TOKEN.length)).split(".");
  return { cookie: sessionToken, key, organizationId: organizationId as string, userId };
};

/** Bring the session to where Better Auth renews it: a day into its seven. */
const makeRenewalDue = async (key: string) => {
  const stored = await env.SESSION_KV.get<{ session: object; user: object }>(key, "json");
  const expiresAt = new Date(Date.now() + 5 * DAY_MS).toISOString();
  await env.SESSION_KV.put(
    key,
    JSON.stringify({ ...stored, session: { ...stored?.session, expiresAt } }),
  );
};

const kvWith = (overrides: Partial<Pick<KVNamespace, "get" | "put">>): KVNamespace =>
  new Proxy(env.SESSION_KV, {
    get: (target, property) => {
      const value: unknown = Reflect.get(overrides, property) ?? Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

const getWith = async (workerEnv: Env, path: string, headers: Record<string, string>) => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    incomingRequest(`http://localhost${path}`, { headers }),
    workerEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
};

const storedExpiry = async (token: string): Promise<string | undefined> => {
  const stored = await env.SESSION_KV.get<{ session: { expiresAt: string } }>(token, "json");
  return stored?.session.expiresAt;
};

/** What the browser still sends once the five-minute cache cookie has run out. */
const withoutSessionCache = (cookie: string) =>
  cookie
    .split("; ")
    .filter((pair) => /^__Secure-better-auth\.(?:session_token|dont_remember)=./u.test(pair))
    .join("; ");

describe("a session that must stay short", () => {
  it("is not extended by the API while impersonating a user", async () => {
    const target = await signUpWithOrganization("impersonated");
    const { userId } = await signUp("impersonator");
    await env.DB.prepare(`UPDATE "user" SET "role" = 'admin', "approved" = 1 WHERE "id" = ?`)
      .bind(userId)
      .run();
    const admin = await post("/api/auth/sign-in/email", {
      email: "impersonator@example.com",
      password: "SecureP@ss123",
    });
    const impersonated = await post(
      "/api/auth/admin/impersonate-user",
      { userId: target.userId },
      { cookie: parseCookies(admin) },
    );
    expect(impersonated.status).toBe(200);
    const { session } = await impersonated.json();
    const cookie = withoutSessionCache(parseCookies(impersonated));
    expect(cookie).toContain("dont_remember");
    const before = await storedExpiry(session.token);
    expect(Date.parse(before ?? "")).toBeLessThan(Date.now() + DAY_MS);

    const response = await get("/api/projects", { cookie });

    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toStrictEqual([]);
    await expect(storedExpiry(session.token)).resolves.toBe(before);
  });

  it("is not extended by the API after a sign-in that is not remembered", async () => {
    await signUpWithOrganization("not-remembered");
    const signedIn = await post("/api/auth/sign-in/email", {
      email: "not-remembered@example.com",
      password: "SecureP@ss123",
      rememberMe: false,
    });
    expect(signedIn.status).toBe(200);
    const { token } = await signedIn.json();
    const before = await storedExpiry(token);

    const response = await get("/api/projects", {
      cookie: withoutSessionCache(parseCookies(signedIn)),
    });

    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toStrictEqual([]);
    await expect(storedExpiry(token)).resolves.toBe(before);
  });
});

describe("session renewal", () => {
  it.each([
    ["/api/projects", 200],
    ["/api/builds/missing-build", 404],
  ])("hands the browser the renewed cookie from %s", async (path, status) => {
    const { cookie, key } = await signUpWithOrganization(`renewed-${status}`);
    await makeRenewalDue(key);

    const response = await get(path, { cookie });

    expect(response.status).toBe(status);
    // Never `session_data`: a late response could undo a switch of organization.
    expect(response.headers.getSetCookie()).toStrictEqual([
      expect.stringMatching(/^__Secure-better-auth\.session_token=.+Max-Age=604800/u),
    ]);
    const again = await get(path, { cookie });
    expect(again.headers.getSetCookie()).toStrictEqual([]);
  });

  it("is not used up by a download, which cannot return the cookie", async () => {
    const { cookie, key } = await signUpWithOrganization("renewal-kept");
    await makeRenewalDue(key);

    await get("/api/builds/missing-build/artifact", { cookie });

    const next = await get("/api/projects", { cookie });
    expect(next.headers.getSetCookie()).toHaveLength(1);
  });

  it("does not fail requests that arrive together over KV's write limit", async () => {
    const { cookie, key } = await signUpWithOrganization("renewal-crowd");
    await makeRenewalDue(key);
    const lastWrite = new Map<string, number>();
    const SESSION_KV = kvWith({
      put: (async (name: string, value: string, options?: KVNamespacePutOptions) => {
        const now = Date.now();
        if (now - (lastWrite.get(name) ?? 0) < 1000) {
          throw new Error("KV PUT failed: 429 Too Many Requests");
        }
        lastWrite.set(name, now);
        await env.SESSION_KV.put(name, value, options);
      }) as KVNamespace["put"],
    });
    const workerEnv = { ...env, SESSION_KV };

    const responses = await Promise.all(
      Array.from({ length: 6 }, async () => getWith(workerEnv, "/api/projects", { cookie })),
    );

    expect(responses.map((response) => response.status)).toStrictEqual([
      200, 200, 200, 200, 200, 200,
    ]);
    await expect(storedExpiry(key)).resolves.toSatisfy(
      (expiresAt: string) => Date.parse(expiresAt) > Date.now() + 6 * DAY_MS,
    );
  }, 15_000);

  it("answers 401 when the session is deleted meanwhile", async () => {
    const { cookie, key } = await signUpWithOrganization("renewal-lost");
    await makeRenewalDue(key);
    let reads = 0;
    const SESSION_KV = kvWith({
      get: (async (name: string) => {
        if (name !== key) {
          return env.SESSION_KV.get(name);
        }
        reads += 1;
        return reads === 1 ? env.SESSION_KV.get(name) : null;
      }) as KVNamespace["get"],
    });

    const response = await getWith({ ...env, SESSION_KV }, "/api/projects", { cookie });

    expect(response.status).toBe(401);
  });
});

describe("a storage failure while signing a request in", () => {
  const failing = async () => {
    throw new Error("storage is down");
  };

  it.each(["/api/projects", "/api/builds/missing-build/artifact"])(
    "in KV answers 500, not 401: %s",
    async (path) => {
      const { cookie } = await signUpWithOrganization(`kv-down-${path.length}`);
      const SESSION_KV = kvWith({ get: failing });

      const response = await getWith({ ...env, SESSION_KV }, path, { cookie });

      expect(response.status).toBe(500);
    },
  );

  it("in D1 answers 500, not 401", async () => {
    const { cookie } = await signUpWithOrganization("d1-down");
    const DB = new Proxy(env.DB, {
      get: (target, property) => {
        if (property === "prepare") {
          return () => ({ bind: () => ({ first: failing }) });
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const response = await getWith({ ...env, DB }, "/api/projects", { cookie });

    expect(response.status).toBe(500);
  });
});

describe("the organization of a request", () => {
  it("never pairs one organization with the role held in another", async () => {
    const owner = await signUpWithOrganization("race-owner");
    const member = await signUpWithOrganization("race-member");
    await env.DB.prepare(
      `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, 'member', ?)`,
    )
      .bind(crypto.randomUUID(), owner.organizationId, member.userId, new Date().toISOString())
      .run();
    const activated = await post(
      "/api/auth/organization/set-active",
      { organizationId: owner.organizationId },
      { cookie: member.cookie },
    );
    expect(activated.status).toBe(200);
    // Every read after the first one sees the member's own organization active.
    let reads = 0;
    const SESSION_KV = kvWith({
      get: (async (name: string) => {
        const value = await env.SESSION_KV.get(name);
        if (name !== member.key || value === null) {
          return value;
        }
        reads += 1;
        return reads === 1 ? value : value.replace(owner.organizationId, member.organizationId);
      }) as KVNamespace["get"],
    });

    const response = await getWith({ ...env, SESSION_KV }, "/api/me", { cookie: member.cookie });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      activeOrganization: { id: owner.organizationId, role: "member" },
      orgRole: "member",
    });
  });
});

describe(createAuth, () => {
  it("builds one instance per environment", async () => {
    const workerEnv = { ...env };
    const first = createAuth(workerEnv);
    await first.$context;

    expect(createAuth(workerEnv)).toBe(first);
    expect(createAuth({ ...env })).not.toBe(first);
  });

  it("serves requests that arrive together before it has started", async () => {
    const { cookie } = await signUpWithOrganization("cold-start");
    const workerEnv = { ...env };

    const responses = await Promise.all(
      Array.from({ length: 5 }, async () => getWith(workerEnv, "/api/projects", { cookie })),
    );

    expect(responses.map((response) => response.status)).toStrictEqual([200, 200, 200, 200, 200]);
  });
});
