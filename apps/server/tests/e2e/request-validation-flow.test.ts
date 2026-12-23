import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, parseCookies, post } = setupE2EWorker();

describe("Request validation flow", () => {
  let cookies: string;
  let projectId: string;

  it("registers a user and creates a project", async () => {
    const signUp = await post("/api/auth/sign-up/email", {
      name: "Validation User",
      email: "validation-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(signUp.status).toBe(200);
    cookies = parseCookies(signUp);

    const orgResponse = await post(
      "/api/auth/organization/create",
      { name: "Validation Org", slug: "validation-org" },
      { cookie: cookies },
    );
    expect(orgResponse.status).toBe(200);
    const org = await orgResponse.json();
    cookies = parseCookies(orgResponse) || cookies;

    const setActive = await post(
      "/api/auth/organization/set-active",
      { organizationId: org.id },
      { cookie: cookies },
    );
    expect(setActive.status).toBe(200);
    cookies = parseCookies(setActive) || cookies;

    const project = await post(
      "/api/projects",
      { name: "Validation Project", slug: "validation" },
      { cookie: cookies },
    );
    expect(project.status).toBe(201);
    ({ id: projectId } = await project.json());
  });

  it("says which field of the body is wrong", async () => {
    const response = await post(
      "/api/projects",
      { name: "", slug: "validation-2" },
      { cookie: cookies },
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      _tag: "BadRequest",
      code: "BAD_REQUEST",
      message: expect.stringMatching(/^Invalid request body: name: /u),
    });
  });

  it("asks for credentials before judging the request", async () => {
    const body = await post("/api/projects", { name: "" });
    expect(body.status).toBe(401);
    const query = await get("/api/projects?limit=abc");
    expect(query.status).toBe(401);
  });

  it.each(["limit=abc", "limit=-1", "limit=0", "limit=1.5", "limit=", "page=0", "page=abc"])(
    "refuses ?%s",
    async (pagination) => {
      const response = await get(`/api/updates?projectId=${projectId}&${pagination}`, {
        cookie: cookies,
      });
      expect(response.status).toBe(400);
      const [name] = pagination.split("=");
      await expect(response.json()).resolves.toMatchObject({
        message: expect.stringContaining(`Invalid request query: ${name}: `),
      });
    },
  );

  it("refuses a cursor page with a bad limit", async () => {
    const response = await get("/api/audit-logs?limit=abc", { cookie: cookies });
    expect(response.status).toBe(400);
  });

  it("lowers a limit above the maximum, and accepts a page past the end", async () => {
    const response = await get(`/api/updates?projectId=${projectId}&limit=100000`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ page: 1, limit: 100 });

    const past = await get(`/api/projects?page=${Number.MAX_SAFE_INTEGER}&limit=100`, {
      cookie: cookies,
    });
    expect(past.status).toBe(200);
    await expect(past.json()).resolves.toMatchObject({ items: [] });
  });

  it("documents the refusal and the bounds in the OpenAPI document", async () => {
    const response = await get("/api/openapi.json");
    expect(response.status).toBe(200);
    const document = await response.json();
    const limitParameter = {
      name: "limit",
      in: "query",
      required: false,
      schema: {
        type: "string",
        description:
          "Items per page: a whole number, at least 1; values above 100 are lowered to 100",
      },
    };
    const operation = document.paths["/api/audit-logs"].get;
    expect(operation.responses).toHaveProperty("400");
    expect(operation.parameters).toContainEqual(limitParameter);

    const paged = document.paths["/api/projects"].get.parameters;
    expect(paged).toContainEqual(limitParameter);
    expect(paged).toContainEqual({
      name: "page",
      in: "query",
      required: false,
      schema: { type: "string", description: "Page number: a whole number, at least 1" },
    });
  });
});
