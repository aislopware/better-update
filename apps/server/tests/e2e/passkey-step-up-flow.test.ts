import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";

import worker from "../../src";
import { incomingRequest } from "../helpers/incoming-request";
import { createSoftwarePasskey } from "../helpers/software-passkey";

import type { JsonResponse } from "../helpers/e2e-worker-pool";

const ORIGIN = "http://localhost";
const RP_ID = "localhost";

// The passkey plugin registers only when WEBAUTHN_RP_ID is set, which the shared
// `setupE2EWorker` env leaves out, so this file dispatches with an env of its own.
const webauthnEnv = { ...env, WEBAUTHN_RP_ID: RP_ID, WEBAUTHN_ORIGINS: ORIGIN };

/** A browser's cookie jar: later responses overwrite and expire what is there. */
const createBrowser = () => {
  const jar = new Map<string, string>();
  const request = async (
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<JsonResponse> => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      incomingRequest(`${ORIGIN}${path}`, {
        method,
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      webauthnEnv,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    response.headers.getSetCookie().forEach((cookie) => {
      const [pair = ""] = cookie.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      if (/max-age=0(?:;|$)/iu.test(cookie)) {
        jar.delete(name);
      } else {
        jar.set(name, pair.slice(separator + 1));
      }
    });
    return response;
  };
  return {
    get: async (path: string) => request("GET", path),
    post: async (path: string, body: unknown) => request("POST", path, body),
  };
};

type Browser = ReturnType<typeof createBrowser>;
type Passkey = Awaited<ReturnType<typeof createSoftwarePasskey>>;

const PASSWORD = "SecureP@ss123";

/** Sign up, own an active org, and enroll a passkey straight into D1. */
const setupUser = async (slug: string) => {
  const email = `${slug}@example.com`;
  const browser = createBrowser();
  const signUp = await browser.post("/api/auth/sign-up/email", {
    name: slug,
    email,
    password: PASSWORD,
  });
  expect(signUp.status).toBe(200);
  const { user } = await signUp.json();

  const created = await browser.post("/api/auth/organization/create", { name: slug, slug });
  expect(created.status).toBe(200);
  const { id: organizationId } = await created.json();
  const activated = await browser.post("/api/auth/organization/set-active", { organizationId });
  expect(activated.status).toBe(200);

  const passkey = await createSoftwarePasskey();
  await env.DB.prepare(
    `INSERT INTO "passkey"
       ("id", "public_key", "user_id", "credential_id", "counter", "device_type", "backed_up")
     VALUES (?, ?, ?, ?, 0, 'singleDevice', 0)`,
  )
    .bind(crypto.randomUUID(), passkey.publicKey, user.id, passkey.credentialId)
    .run();

  return { browser, email, passkey, userId: user.id as string };
};

const signAssertion = async (browser: Browser, passkey: Passkey, origin = ORIGIN) => {
  const options = await browser.get("/api/auth/passkey/generate-authenticate-options");
  expect(options.status).toBe(200);
  const { challenge } = await options.json();
  // Counter 0, as from an authenticator without one: a rising counter would refuse
  // a replay on its own and hide a challenge that was not consumed.
  const response = await passkey.assert({ challenge, origin, rpId: RP_ID, counter: 0 });
  return { assertionJson: JSON.stringify({ response }) };
};

const listSessionTokens = async (browser: Browser): Promise<readonly string[]> => {
  const response = await browser.get("/api/auth/list-sessions");
  expect(response.status).toBe(200);
  const sessions = await response.json<readonly { readonly token: string }[]>();
  return sessions.map(({ token }) => token).toSorted();
};

const listStepUps = async (userId: string) => {
  const { results } = await env.DB.prepare(
    `SELECT "session_id", "verified_at" FROM "passkey_step_up" WHERE "user_id" = ?`,
  )
    .bind(userId)
    .all<{ session_id: string; verified_at: string }>();
  return results;
};

const expectRefused = async (response: JsonResponse, message: string) => {
  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toMatchObject({ message });
};

describe("passkey step-up", () => {
  it("records a step-up for the session and leaves no other session behind", async () => {
    const { browser, passkey, userId } = await setupUser("step-up-ok");
    const session = await browser.get("/api/auth/get-session");
    const { session: current } = await session.json();
    const sessionsBefore = await listSessionTokens(browser);
    expect(sessionsBefore).toHaveLength(1);

    const response = await browser.post(
      "/api/web-vault/step-up",
      await signAssertion(browser, passkey),
    );

    expect(response.status).toBe(200);
    const { verifiedAt } = await response.json();
    await expect(listStepUps(userId)).resolves.toStrictEqual([
      { session_id: current.id, verified_at: verifiedAt },
    ]);
    await expect(listSessionTokens(browser)).resolves.toStrictEqual(sessionsBefore);
  });

  it("refuses a replayed assertion", async () => {
    const { browser, passkey } = await setupUser("step-up-replay");
    const assertion = await signAssertion(browser, passkey);

    const first = await browser.post("/api/web-vault/step-up", assertion);
    expect(first.status).toBe(200);

    await expectRefused(
      await browser.post("/api/web-vault/step-up", assertion),
      "Passkey verification failed.",
    );
  });

  it("refuses an assertion made on an untrusted origin", async () => {
    const { browser, passkey, userId } = await setupUser("step-up-origin");
    const assertion = await signAssertion(browser, passkey, "https://untrusted.example.com");

    await expectRefused(
      await browser.post("/api/web-vault/step-up", assertion),
      "Passkey verification failed.",
    );
    await expect(listStepUps(userId)).resolves.toStrictEqual([]);
  });

  it("refuses another user's passkey and gives that user no session", async () => {
    const owner = await setupUser("step-up-owner");
    const other = await setupUser("step-up-other");
    const otherSessionsBefore = await listSessionTokens(other.browser);

    await expectRefused(
      await owner.browser.post(
        "/api/web-vault/step-up",
        await signAssertion(owner.browser, other.passkey),
      ),
      "That passkey does not belong to the signed-in user.",
    );
    await expect(listStepUps(owner.userId)).resolves.toStrictEqual([]);
    await expect(listStepUps(other.userId)).resolves.toStrictEqual([]);
    await expect(listSessionTokens(other.browser)).resolves.toStrictEqual(otherSessionsBefore);
  });

  it("refuses a revoked session that the cookie cache still vouches for", async () => {
    const { browser, email, passkey, userId } = await setupUser("step-up-revoked");
    const [token] = await listSessionTokens(browser);
    const assertion = await signAssertion(browser, passkey);

    const second = createBrowser();
    const signIn = await second.post("/api/auth/sign-in/email", { email, password: PASSWORD });
    expect(signIn.status).toBe(200);
    const revoked = await second.post("/api/auth/revoke-session", { token });
    await expect(revoked.json()).resolves.toStrictEqual({ status: true });

    // The cached session cookie still opens the rest of the API.
    const cached = await browser.get("/api/projects");
    expect(cached.status).toBe(200);

    await expectRefused(
      await browser.post("/api/web-vault/step-up", assertion),
      "Your session has ended. Sign in again.",
    );
    await expect(listStepUps(userId)).resolves.toStrictEqual([]);
  });
});
