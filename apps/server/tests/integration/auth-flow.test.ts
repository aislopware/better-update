import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";

import worker from "../../src";
import { incomingRequest } from "../helpers/incoming-request";

import type { JsonResponse } from "../helpers/e2e-worker-pool";

const request = async (url: string, init?: RequestInit): Promise<JsonResponse> => {
  const req = incomingRequest(`http://localhost${url}`, init);
  const ctx = createExecutionContext();
  return worker.fetch(req, env, ctx).then(async (response) => {
    await waitOnExecutionContext(ctx);
    return response;
  });
};

const jsonPost = async (url: string, body: unknown) =>
  request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("Auth flow (Better Auth + D1)", () => {
  it("GET /api/auth/ok returns 200", async () => {
    const response = await request("/api/auth/ok");
    expect(response.status).toBe(200);
  });

  it("registers a new user via email/password", async () => {
    const response = await jsonPost("/api/auth/sign-up/email", {
      name: "Test User",
      email: "test@example.com",
      password: "SecureP@ss123",
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.user?.email).toBe("test@example.com");
  });

  it("signs in with email/password", async () => {
    const response = await jsonPost("/api/auth/sign-in/email", {
      email: "test@example.com",
      password: "SecureP@ss123",
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.user?.email).toBe("test@example.com");
    // The cookie is what the browser signs in with; the token alone is not enough.
    expect(response.headers.getSetCookie()).toStrictEqual(
      expect.arrayContaining([expect.stringMatching(/session_token=[^;]+/)]),
    );
  });

  it("rejects invalid credentials", async () => {
    const response = await jsonPost("/api/auth/sign-in/email", {
      email: "test@example.com",
      password: "wrongpassword",
    });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
  });
});
