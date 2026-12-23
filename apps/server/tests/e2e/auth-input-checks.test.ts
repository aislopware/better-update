import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, post } = setupE2EWorker();

// Better Auth hands these values to the database, or to KV, as they came. Bad
// input is the caller's fault and must be answered 4xx.
describe("bad input to the auth routes", () => {
  let organizationId: string;
  let owner: { cookie: string };

  beforeAll(async () => {
    ({ organizationId, owner } = await createOrg("auth-input"));
  });

  it.each([
    ["", 200],
    ["&limit=10&offset=0", 200],
    ["&limit=1.5", 400],
    ["&offset=1e30", 400],
    ["&sortBy=x", 400],
    ["&sortBy=1", 400],
    ["&sortBy=createdAt", 400],
    ["&filterField=nope&filterValue=1", 400],
  ])("answers the member list, only paged: %j is %i", async (query, status) => {
    const response = await get(
      `/api/auth/organization/list-members?organizationId=${organizationId}${query}`,
      owner,
    );
    expect(response.status).toBe(status);
  });

  it.each([
    ["an array as name", { name: [null] }],
    ["an object as name", { name: { token: {} } }],
    ["a number as name", { name: 5 }],
    ["null as name", { name: null }],
    ["a name longer than 255 characters", { name: "n".repeat(256) }],
    ["an object as image", { image: {} }],
    ["an image longer than 2048 characters", { image: "i".repeat(2049) }],
  ])("refuses %s", async (_name, body) => {
    const response = await post("/api/auth/update-user", body, owner);
    expect(response.status).toBe(400);
    const session = await get("/api/auth/get-session?disableCookieCache=true", owner);
    const { user } = await session.json();
    expect(user).toMatchObject({ name: "auth-input-owner" });
  });

  it.each([
    { name: "Alex Example" },
    { image: "https://assets.example.com/avatars/1.png?v=2" },
    { image: null },
  ])("saves what the profile page sends: %j", async (body) => {
    const response = await post("/api/auth/update-user", body, owner);
    expect(response.status).toBe(200);
    const session = await get("/api/auth/get-session?disableCookieCache=true", owner);
    const { user } = await session.json();
    expect(user).toMatchObject(body);
  });

  // Workers KV refuses a key of more than 512 bytes, and tokens are KV keys.
  it("answers for a token longer than a KV key as for an unknown one", async () => {
    const token = "a".repeat(600);
    const bearer = await get("/api/me", { authorization: `Bearer ${token}` });
    expect(bearer.status).toBe(401);
    const session = await get("/api/auth/get-session", { authorization: `Bearer ${token}` });
    expect(session.status).toBe(200);
    await expect(session.json()).resolves.toBeNull();
    const exchange = await post("/api/auth/one-time-token/verify", { token });
    expect(exchange.status).toBe(400);
    const reset = await post("/api/auth/reset-password", { token, newPassword: "SecureP@ss124" });
    expect(reset.status).toBe(400);
  });
});
