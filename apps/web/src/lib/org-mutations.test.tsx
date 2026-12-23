import { QueryClient } from "@tanstack/react-query";

import { createAndActivateOrg, deleteOrg } from "./org-mutations";

// The auth client keeps the `fetch` it finds when its module loads, so the stub
// has to be in place before the imports above run.
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", mock);
  return mock;
});

describe(createAndActivateOrg, () => {
  // Both calls write the same session keys, and KV refuses a second write to a
  // key within a second.
  it("leaves writing the active organization to set-active", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ id: "org-1", name: "Org", slug: "org" }),
    );

    await expect(
      createAndActivateOrg(new QueryClient(), { name: "Org", slug: "org" }),
    ).resolves.toMatchObject({
      id: "org-1",
    });

    const sent = fetchMock.mock.calls.map(([input, init]) => ({
      path: new URL(input instanceof Request ? input.url : input).pathname,
      body: JSON.parse(init?.body as string),
    }));
    expect(sent).toStrictEqual([
      {
        path: "/api/auth/organization/create",
        body: { name: "Org", slug: "org", keepCurrentActiveOrganization: true },
      },
      { path: "/api/auth/organization/set-active", body: { organizationId: "org-1" } },
    ]);
  });
});

describe("a new organization that cannot be activated", () => {
  it("still counts as created", async () => {
    fetchMock.mockImplementation(async (input) =>
      String(input instanceof Request ? input.url : input).endsWith("/organization/create")
        ? Response.json({ id: "org-1", name: "Org", slug: "org" })
        : Response.json({ message: "Try later" }, { status: 503 }),
    );

    await expect(
      createAndActivateOrg(new QueryClient(), { name: "Org", slug: "org" }),
    ).resolves.toMatchObject({ id: "org-1" });
  });
});

describe(deleteOrg, () => {
  it("rejects with the server's error code", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ code: "SESSION_NOT_FRESH", message: "Sign in again" }, { status: 403 }),
    );

    await expect(deleteOrg("org-1")).rejects.toMatchObject({
      code: "SESSION_NOT_FRESH",
      message: "Sign in again",
    });
  });
});
