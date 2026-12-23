import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";

import worker from "../../src";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";
import { incomingRequest } from "../helpers/incoming-request";

const { get, getBaseUrl, parseCookies, post } = setupE2EWorker();

/** Signs a user up and activates an organization of theirs. */
const signInWithOrganization = async (): Promise<string> => {
  const signUp = await post("/api/auth/sign-up/email", {
    name: "Disconnect User",
    email: "disconnect@example.com",
    password: "SecureP@ss123",
  });
  const cookie = parseCookies(signUp);
  const created = await post(
    "/api/auth/organization/create",
    { name: "Disconnect Org", slug: "disconnect-org" },
    { cookie },
  );
  const { id: organizationId } = await created.json();
  const activated = await post("/api/auth/organization/set-active", { organizationId }, { cookie });
  expect(activated.status).toBe(200);
  return parseCookies(activated) || cookie;
};

describe("client disconnect", () => {
  it("finishes a mutation whose client went away", async () => {
    const cookie = await signInWithOrganization();
    const client = new AbortController();
    const ctx = createExecutionContext();

    const pending = worker.fetch(
      incomingRequest(`${getBaseUrl()}/api/projects`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin: getBaseUrl() },
        body: JSON.stringify({ name: "Kept Project", slug: "kept-project" }),
        signal: client.signal,
      }),
      env,
      ctx,
    );
    client.abort();
    const response = await pending;
    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(201);
    const listed = await get("/api/projects", { cookie });
    const { items } = await listed.json<{ items: { slug: string }[] }>();
    expect(items.map(({ slug }) => slug)).toContain("kept-project");
  });
});
