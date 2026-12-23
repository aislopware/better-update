import { env } from "cloudflare:workers";

import { createAuth } from "../../src/auth";
import { incomingRequest } from "../helpers/incoming-request";

// Sign-in through GitHub as deployed (no TEST_MODE), with GitHub's three
// endpoints answered here.

interface GithubAccount {
  readonly id: number;
  readonly email: string;
  readonly verified: boolean;
}

const LOGIN_PAGE = "http://localhost/auth/login";
const workerEnv = {
  ...env,
  TEST_MODE: "false",
  SUPERADMIN_EMAILS: "superadmin@example.com",
};

/** The cookies a response sets, without the ones it clears. */
const parseCookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0] ?? "")
    .filter((cookie) => !cookie.endsWith("="))
    .join("; ");

const send = async (path: string, init: RequestInit = {}) =>
  createAuth(workerEnv).handler(
    incomingRequest(`http://localhost/api/auth${path}`, {
      ...init,
      headers: {
        origin: "http://localhost",
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
      redirect: "manual",
    }),
  );

const stubGithub = ({ id, email, verified }: GithubAccount) => {
  const answers: Record<string, unknown> = {
    "https://github.com/login/oauth/access_token": {
      access_token: "token",
      token_type: "bearer",
      scope: "user:email",
    },
    "https://api.github.com/user": { id, login: `user-${id}`, name: `User ${id}`, email },
    "https://api.github.com/user/emails": [{ email, primary: true, verified }],
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    Response.json(answers[input instanceof Request ? input.url : String(input)] ?? null),
  );
};

/** Run the whole OAuth round trip; `cookie` links to a signed-in user instead. */
const throughGithub = async (account: GithubAccount, cookie?: string) => {
  stubGithub(account);
  const started = await send(cookie === undefined ? "/sign-in/social" : "/link-social", {
    method: "POST",
    body: JSON.stringify({ provider: "github", callbackURL: "http://localhost/home" }),
    ...(cookie === undefined ? {} : { headers: { cookie } }),
  });
  expect(started.status).toBe(200);
  const { url } = await started.json<{ url: string }>();
  const state = new URL(url).searchParams.get("state");
  const finished = await send(`/callback/github?code=code&state=${state}`, {
    headers: { cookie: [cookie, parseCookies(started)].filter(Boolean).join("; ") },
  });
  expect(finished.status).toBe(302);
  return { cookie: parseCookies(finished), location: finished.headers.get("location") };
};

const findUser = async (email: string) =>
  env.DB.prepare(`SELECT "id", "role", "approved", "email_verified" FROM "user" WHERE "email" = ?`)
    .bind(email)
    .first<{ id: string; role: string; approved: number; email_verified: number }>();

const countAccounts = async (userId: string | undefined) =>
  env.DB.prepare(`SELECT COUNT(*) AS "count" FROM "account" WHERE "user_id" = ?`)
    .bind(userId ?? null)
    .first("count");

describe("an address the provider has not verified", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("cannot sign up, and the login page is told why", async () => {
    const warn = vi.spyOn(console, "warn");
    const { location } = await throughGithub({
      id: 1,
      email: "unverified@example.com",
      verified: false,
    });

    const target = new URL(location ?? "");
    expect(`${target.origin}${target.pathname}`).toBe(LOGIN_PAGE);
    expect(target.searchParams.get("error")).toBe("email_not_verified");
    await expect(findUser("unverified@example.com")).resolves.toBeNull();

    const logged = warn.mock.calls.map(([line]) => String(line)).join("\n");
    expect(logged).toContain('"provider":"github"');
    expect(logged).not.toContain("unverified@example.com");
  });

  it("cannot be linked to a signed-in user", async () => {
    const email = "linking@example.com";
    const { cookie } = await throughGithub({ id: 2, email, verified: true });
    const user = await findUser(email);
    await expect(countAccounts(user?.id)).resolves.toBe(1);

    const { location } = await throughGithub({ id: 3, email, verified: false }, cookie);

    expect(new URL(location ?? "").searchParams.get("error")).toBe("email_not_verified");
    await expect(countAccounts(user?.id)).resolves.toBe(1);
  });

  it("cannot take over the account of a user with that address", async () => {
    const email = "victim@example.com";
    await throughGithub({ id: 4, email, verified: true });
    const user = await findUser(email);

    const { location, cookie } = await throughGithub({ id: 5, email, verified: false });

    expect(new URL(location ?? "").searchParams.get("error")).toBe("account_not_linked");
    expect(cookie).not.toContain("session_token=");
    await expect(countAccounts(user?.id)).resolves.toBe(1);
  });

  it("does not stop an existing user from signing in", async () => {
    const account = { id: 6, email: "existing@example.com" };
    await throughGithub({ ...account, verified: true });
    await env.DB.prepare(`UPDATE "user" SET "email_verified" = 0 WHERE "email" = ?`)
      .bind(account.email)
      .run();

    const { location, cookie } = await throughGithub({ ...account, verified: false });

    expect(location).toBe("http://localhost/home");
    expect(cookie).toContain("session_token=");
  });
});

describe("an address the provider verified", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("signs up unapproved, and a superadmin address is promoted", async () => {
    await throughGithub({ id: 7, email: "ordinary@example.com", verified: true });
    await throughGithub({ id: 8, email: "superadmin@example.com", verified: true });

    await expect(findUser("ordinary@example.com")).resolves.toMatchObject({
      role: "user",
      approved: 0,
      email_verified: 1,
    });
    await expect(findUser("superadmin@example.com")).resolves.toMatchObject({
      role: "admin",
      approved: 1,
    });
  });

  it("links a second account of the same person", async () => {
    const email = "two-accounts@example.com";
    await throughGithub({ id: 9, email, verified: true });
    const { location } = await throughGithub({ id: 10, email, verified: true });

    expect(location).toBe("http://localhost/home");
    const user = await findUser(email);
    await expect(countAccounts(user?.id)).resolves.toBe(2);
  });
});
