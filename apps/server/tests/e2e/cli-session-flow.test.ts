import { env, exports } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, parseCookies, post } = setupE2EWorker();

const rand = () => crypto.randomUUID();

// A freshly generated device identity, as the CLI would register it.
const deviceKeyBody = (label: string) => ({
  kind: "device" as const,
  publicKey: `age1${rand()}${rand()}`,
  label,
  fingerprint: `SHA256:${rand()}`,
});

// ── Browser→CLI handoff: cookie sign-in → one-time token → session bearer ──
//
// Regression coverage for the onboarding blocker. The CLI authenticates with a
// Bearer token; an API-key token carries no userId, so registering a user-owned
// `device` key failed with "Device keys require an interactive user session".
// The CLI now exchanges a one-time token for a real Better Auth session token
// (via the `bearer` + `oneTimeToken` plugins) and sends it as
// `Authorization: Bearer`, so its requests carry a real user.
describe("CLI session auth (bearer + one-time-token)", () => {
  let cookies: string;
  let organizationId: string;
  let sessionToken: string;

  it("signs up and activates an org over the browser cookie", async () => {
    const signup = await post("/api/auth/sign-up/email", {
      name: "CLI Session User",
      email: "cli-session-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(signup.status).toBe(200);
    cookies = parseCookies(signup);

    const org = await post(
      "/api/auth/organization/create",
      { name: "CLI Session Org", slug: "cli-session-org" },
      { cookie: cookies },
    );
    expect(org.status).toBe(200);
    ({ id: organizationId } = await org.json());
    cookies = parseCookies(org) || cookies;

    const active = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookies },
    );
    expect(active.status).toBe(200);
    cookies = parseCookies(active) || cookies;
  });

  it("exchanges a one-time token for a session token via set-auth-token", async () => {
    const generated = await get("/api/auth/one-time-token/generate", { cookie: cookies });
    expect(generated.status).toBe(200);
    const { token } = await generated.json();
    expect(token).toMatch(/./u);

    const verified = await post("/api/auth/one-time-token/verify", { token });
    expect(verified.status).toBe(200);
    const headerToken = verified.headers.get("set-auth-token");
    expect(headerToken).toMatch(/./u);
    sessionToken = headerToken ?? "";
  });

  it("registers a device key over Authorization: Bearer with a real userId", async () => {
    const res = await post("/api/encryption-keys", deviceKeyBody("CLI laptop"), {
      authorization: `Bearer ${sessionToken}`,
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.kind).toBe("device");
    // The bug this fixes: a bearer session resolves a real user, so userId is set
    // and the device key is user-owned (no organizationId).
    expect(body.userId).not.toBeNull();
    expect(body.organizationId).toBeNull();
  });

  it("still rejects a device key when the bearer token is a robot account (no user)", async () => {
    // Robots are project-scoped (spec §1b, v2) — mint a fixture project first.
    const projectRes = await post(
      "/api/projects",
      { name: "CLI Session Fixture", slug: "cli-session-fixture" },
      { cookie: cookies },
    );
    expect(projectRes.status).toBe(201);
    const { id: fixtureProjectId } = await projectRes.json<{ id: string }>();

    const created = await post(
      "/api/robot-accounts",
      {
        name: "ci-runner",
        projectId: fixtureProjectId,
        role: "developer",
        publicKey: `age1${rand()}${rand()}`,
        fingerprint: `SHA256:${rand()}`,
      },
      { cookie: cookies },
    );
    expect(created.status).toBe(201);
    const { bearerSecret: robotBearer } = await created.json<{ bearerSecret: string }>();

    const res = await post("/api/encryption-keys", deviceKeyBody("CI runner"), {
      authorization: `Bearer ${robotBearer}`,
    });
    // NOT an authorization denial: a robot holding ≥ developer on some project is
    // a legitimate vault participant (VAULT_PARTICIPANT_MIN_ROLE — "humans and
    // robots alike"), so `assertVaultParticipant` passes. What it can never
    // satisfy is the invariant that a `device` key is owned by a user, and a
    // robot resolves no user — a request-shape error, so 400 with that exact
    // message rather than 403.
    expect(res.status).toBe(400);
    const resBody = await res.json();
    expect(resBody.message).toContain("Device keys require an interactive user session");
  });
});

// ── The CLI's own session, apart from the browser's ──────────────────

const LOGIN_REFUSED =
  "This login is no longer accepted. Run `better-update login`. In CI, use a robot token (BETTER_UPDATE_ROBOT).";

const createOrganization = async (slug: string, cookie: string): Promise<string> => {
  const response = await post("/api/auth/organization/create", { name: slug, slug }, { cookie });
  expect(response.status).toBe(200);
  const { id } = await response.json();
  return id;
};

/** Signed in, with two organizations, `first` being active. */
const signUpBrowser = async (slug: string) => {
  const signedUp = await post("/api/auth/sign-up/email", {
    name: slug,
    email: `${slug}@example.com`,
    password: "SecureP@ss123",
  });
  expect(signedUp.status).toBe(200);
  const cookie = parseCookies(signedUp);
  const first = await createOrganization(`${slug}-first`, cookie);
  const second = await createOrganization(`${slug}-second`, cookie);

  const activate = async (organizationId: string) => {
    const response = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie },
    );
    expect(response.status).toBe(200);
    return parseCookies(response);
  };
  return { cookie: await activate(first), first, second, activate };
};

const generate = async (headers: Record<string, string>) =>
  get("/api/auth/one-time-token/generate", headers);

const exchange = async (token: string) => post("/api/auth/one-time-token/verify", { token });

const loginCli = async (cookie: string) => {
  const generated = await generate({ cookie });
  expect(generated.status).toBe(200);
  const { token } = await generated.json();
  const verified = await exchange(token);
  expect(verified.status).toBe(200);
  const { session } = await verified.json();
  return {
    bearer: { authorization: `Bearer ${verified.headers.get("set-auth-token")}` },
    oneTimeToken: token as string,
    sessionId: session.id as string,
  };
};

const activeOrganization = async (headers: Record<string, string>) => {
  const response = await get("/api/auth/get-session", headers);
  const body = await response.json();
  return body?.session.activeOrganizationId as string | undefined;
};

/** Without the signed `session_data` cache, so the session is read from KV. */
const sessionTokenOnly = (cookie: string) =>
  cookie
    .split("; ")
    .filter((pair) => pair.startsWith("__Secure-better-auth.session_token="))
    .join("; ");

/** Every login on record for a user, in whichever organization it was written. */
const loginAudits = async (email: string) => {
  const { results } = await env.DB.prepare(
    `SELECT "organization_id" AS "organizationId", "resource_id" AS "sessionId"
     FROM "audit_logs" WHERE "action" = 'cli.login' AND "actor_email" = ?`,
  )
    .bind(email)
    .all();
  return results;
};

const editStoredSession = async (cookie: string, change: Record<string, unknown>) => {
  const [token = ""] = decodeURIComponent(sessionTokenOnly(cookie).split("=")[1] ?? "").split(".");
  const stored = await env.SESSION_KV.get<{ session: object; user: object }>(token, "json");
  await env.SESSION_KV.put(
    token,
    JSON.stringify({ ...stored, session: { ...stored?.session, ...change } }),
  );
};

describe("a CLI login", () => {
  it("starts in the browser's organization and is not moved by it", async () => {
    const browser = await signUpBrowser("cli-own-organization");
    const cli = await loginCli(await browser.activate(browser.second));
    await expect(activeOrganization(cli.bearer)).resolves.toBe(browser.second);

    await browser.activate(browser.first);

    await expect(activeOrganization(cli.bearer)).resolves.toBe(browser.second);
  });

  it("outlives a sign-out in the browser, and ends with its own", async () => {
    const { cookie } = await signUpBrowser("cli-own-sign-out");
    const cli = await loginCli(cookie);
    const other = await loginCli(cookie);

    const signedOut = await post("/api/auth/sign-out", {}, { cookie });
    expect(signedOut.status).toBe(200);
    const afterBrowser = await get("/api/projects", cli.bearer);
    expect(afterBrowser.status).toBe(200);

    // As the CLI sends it: no body, and no `Origin`.
    const loggedOut = await exports.default.fetch("http://localhost/api/auth/sign-out", {
      method: "POST",
      headers: cli.bearer,
    });
    expect(loggedOut.status).toBe(200);
    const afterCli = await get("/api/projects", cli.bearer);
    expect(afterCli.status).toBe(401);
    await expect(afterCli.json()).resolves.toMatchObject({ message: LOGIN_REFUSED });
    const untouched = await get("/api/projects", other.bearer);
    expect(untouched.status).toBe(200);
  });

  it("is written to the audit log of its organization", async () => {
    const { cookie, first } = await signUpBrowser("cli-audit");
    const { sessionId } = await loginCli(cookie);

    const response = await get("/api/audit-logs?action=cli.login", { cookie });
    expect(response.status).toBe(200);
    const { items } = await response.json();
    expect(items).toStrictEqual([
      expect.objectContaining({
        action: "cli.login",
        actorEmail: "cli-audit@example.com",
        organizationId: first,
        resourceId: sessionId,
        resourceType: "vaultAccess",
      }),
    ]);
  });

  it("starts in, and is audited in, the first organization when none is active", async () => {
    const { cookie, first } = await signUpBrowser("cli-none-active");
    const cleared = await post(
      "/api/auth/organization/set-active",
      { organizationId: null },
      { cookie },
    );
    expect(cleared.status).toBe(200);
    await expect(activeOrganization({ cookie: sessionTokenOnly(cookie) })).resolves.toBeNull();

    const cli = await loginCli(sessionTokenOnly(cookie));

    await expect(activeOrganization(cli.bearer)).resolves.toBe(first);
    await expect(loginAudits("cli-none-active@example.com")).resolves.toStrictEqual([
      { organizationId: first, sessionId: cli.sessionId },
    ]);
  });

  it.each([
    [
      "the user was removed from the active organization",
      "cli-removed",
      `DELETE FROM "member" WHERE "organization_id" = ?`,
    ],
    [
      "the active organization was deleted",
      "cli-deleted",
      `DELETE FROM "organization" WHERE "id" = ?`,
    ],
  ])("starts in the remaining organization when %s", async (_case, slug, statement) => {
    const browser = await signUpBrowser(slug);
    await env.DB.prepare(statement).bind(browser.first).run();

    const cli = await loginCli(browser.cookie);

    await expect(activeOrganization(cli.bearer)).resolves.toBe(browser.second);
    const projects = await get("/api/projects", cli.bearer);
    expect(projects.status).toBe(200);
    await expect(loginAudits(`${slug}@example.com`)).resolves.toStrictEqual([
      { organizationId: browser.second, sessionId: cli.sessionId },
    ]);
  });

  it("is refused to a user without any organization", async () => {
    const { cookie } = await signUpBrowser("cli-no-organization");
    const generated = await generate({ cookie });
    const { token } = await generated.json();
    await env.DB.prepare(
      `DELETE FROM "member" WHERE "user_id" = (SELECT "id" FROM "user" WHERE "email" = ?)`,
    )
      .bind("cli-no-organization@example.com")
      .run();

    const refusals = [await generate({ cookie }), await exchange(token)];

    expect(refusals.map((response) => response.status)).toStrictEqual([403, 403]);
    expect(refusals[1]?.headers.get("set-auth-token")).toBeNull();
    await expect(refusals[0]?.json()).resolves.toMatchObject({ code: "NO_ORGANIZATION" });
  });

  it("cannot be used to start another one", async () => {
    const { cookie } = await signUpBrowser("cli-no-renewal");
    const { bearer, oneTimeToken } = await loginCli(cookie);

    const again = await generate(bearer);
    expect(again.status).toBe(403);
    await expect(again.json()).resolves.toMatchObject({ code: "BROWSER_SIGN_IN_REQUIRED" });
    const replayed = await exchange(oneTimeToken);
    expect(replayed.status).toBe(400);
  });

  it("needs a browser sign-in from the last 24 hours", async () => {
    const { cookie } = await signUpBrowser("cli-stale-browser");
    const day = 24 * 60 * 60 * 1000;
    await editStoredSession(cookie, { createdAt: new Date(Date.now() - day).toISOString() });

    const response = await generate({ cookie: sessionTokenOnly(cookie) });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "SESSION_NOT_FRESH" });
  });

  it("is not granted once the browser has signed out", async () => {
    const { cookie } = await signUpBrowser("cli-late-exchange");
    const generated = await generate({ cookie });
    const { token } = await generated.json();
    await post("/api/auth/sign-out", {}, { cookie });

    const response = await exchange(token);

    expect(response.status).toBe(400);
    expect(response.headers.get("set-auth-token")).toBeNull();
  });

  it("cannot delete an organization", async () => {
    const { cookie, first } = await signUpBrowser("cli-no-delete");
    const { bearer } = await loginCli(cookie);

    const response = await post("/api/auth/organization/delete", { organizationId: first }, bearer);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "BROWSER_SIGN_IN_REQUIRED" });
    const projects = await get("/api/projects", { cookie });
    expect(projects.status).toBe(200);
  });
});

describe("a browser session sent as a bearer token", () => {
  const expectRefusedEverywhere = async (headers: Record<string, string>) => {
    const api = await get("/api/projects", headers);
    expect(api.status).toBe(401);
    await expect(api.json()).resolves.toMatchObject({ message: LOGIN_REFUSED });
    const artifact = await get("/api/builds/missing-build/artifact", headers);
    expect(artifact.status).toBe(401);
    await expect(artifact.json()).resolves.toMatchObject({ message: LOGIN_REFUSED });
  };

  const signedValue = (cookie: string) => sessionTokenOnly(cookie).split("=")[1] ?? "";

  it.each([
    ["the cookie value", async (cookie: string) => signedValue(cookie)],
    [
      "the token from get-session",
      async (cookie: string) => {
        const response = await get("/api/auth/get-session", { cookie });
        const { session } = await response.json();
        return session.token as string;
      },
    ],
  ])("is refused with the way out: %s", async (name, tokenOf) => {
    const { cookie } = await signUpBrowser(`replay-${name.replaceAll(" ", "-")}`);
    const authorization = `Bearer ${await tokenOf(cookie)}`;

    await expectRefusedEverywhere({ authorization });
  });

  it("cannot be marked as a CLI login by the client", async () => {
    const { cookie } = await signUpBrowser("replay-marked");

    await post("/api/auth/update-session", { client: "cli" }, { cookie });

    const response = await get("/api/projects", {
      authorization: `Bearer ${signedValue(cookie)}`,
    });
    expect(response.status).toBe(401);
  });

  it.each(["a.b", "junk"])("does not fall back to the cookie sent along: %s", async (token) => {
    const { cookie } = await signUpBrowser(`replay-with-cookie-${token.length}`);

    await expectRefusedEverywhere({ cookie, authorization: `Bearer ${token}` });
  });
});
