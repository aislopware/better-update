import { authInputChecks } from "./input-checks";
import { MEMBER_PAGE_LIMIT, memberListLimit } from "./member-list-limit";

/** Runs the before-hooks of `plugin` that match `path`, as Better Auth does ahead of the endpoint. */
const runHooks = async (
  plugin: ReturnType<typeof authInputChecks> | ReturnType<typeof memberListLimit>,
  request: { readonly path: string; readonly query?: unknown; readonly body?: unknown },
) =>
  Promise.all(
    plugin.hooks.before
      .filter(({ matcher }) => matcher(request as never))
      .map(async ({ handler }) => handler(request as never)),
  );

describe(authInputChecks, () => {
  const members = async (query?: Record<string, string>) =>
    runHooks(authInputChecks(), { path: "/organization/list-members", query });
  const profile = async (body: unknown) =>
    runHooks(authInputChecks(), { path: "/update-user", body });

  it("refuses to sort or filter the member list by a caller's column", async () => {
    await expect(members({ sortBy: "nope" })).rejects.toThrow("cannot be sorted or filtered");
    await expect(members({ filterField: "nope" })).rejects.toThrow("cannot be sorted or filtered");
  });

  it("accepts only whole numbers as limit and offset", async () => {
    await expect(members({ limit: "1.5" })).rejects.toThrow("whole numbers");
    await expect(members({ offset: "1e30" })).rejects.toThrow("whole numbers");
    await expect(members({ limit: "20", offset: "40" })).resolves.toHaveLength(1);
    await expect(members()).resolves.toHaveLength(1);
  });

  it("accepts only text of a bounded length as name and image", async () => {
    await expect(profile({ name: { first: "A" } })).rejects.toThrow("name must be text");
    await expect(profile({ name: "x".repeat(256) })).rejects.toThrow("name must be text");
    await expect(profile({ image: 7 })).rejects.toThrow("image must be a URL");
    await expect(profile({ image: "x".repeat(2049) })).rejects.toThrow("image must be a URL");
    await expect(profile({ name: "x".repeat(255), image: null })).resolves.toHaveLength(1);
    await expect(profile({ image: "https://example.com/a.png" })).resolves.toHaveLength(1);
    await expect(profile("not an object")).resolves.toHaveLength(1);
  });

  it("leaves other routes alone", async () => {
    await expect(
      runHooks(authInputChecks(), { path: "/get-session", query: { sortBy: "nope" } }),
    ).resolves.toHaveLength(0);
  });
});

describe(memberListLimit, () => {
  const query = async (requested?: Record<string, string>) => {
    const [result] = await runHooks(memberListLimit(), {
      path: "/organization/list-members",
      query: requested,
    });
    return result;
  };

  it("keeps a page within what one D1 statement can bind, in a fixed order", async () => {
    const page = (limit: number) => ({ context: { query: { limit, sortBy: "createdAt" } } });
    await expect(query()).resolves.toMatchObject(page(MEMBER_PAGE_LIMIT));
    await expect(query({ limit: "500" })).resolves.toMatchObject(page(MEMBER_PAGE_LIMIT));
    await expect(query({ limit: "0" })).resolves.toMatchObject(page(MEMBER_PAGE_LIMIT));
    await expect(query({ limit: "20" })).resolves.toMatchObject(page(20));
  });
});
