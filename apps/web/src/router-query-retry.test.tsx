import { runApi } from "@better-update/api-client";

import { AuthClientError } from "./lib/auth-client";
import { getRouter } from "./router";

const failWith = async (response: Response): Promise<Error> => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
  return runApi((api) => api.environments.list()).then(
    () => new Error("expected a rejection"),
    (error: unknown) => (error instanceof Error ? error : new Error("expected an Error")),
  );
};

describe("query retry policy", () => {
  const { queryClient } = getRouter().options.context;
  const { retry } = queryClient.getDefaultOptions().queries ?? {};
  const retries = (failureCount: number, error: Error) =>
    typeof retry === "function" ? retry(failureCount, error) : undefined;

  it("retries an overloaded server up to three times", async () => {
    const error = await failWith(new Response(null, { status: 503 }));
    expect([0, 2, 3].map((count) => retries(count, error))).toStrictEqual([true, true, false]);
  });

  it("shows a declared API error at once", async () => {
    const error = await failWith(
      Response.json({ _tag: "NotFound", message: "Gone" }, { status: 404 }),
    );
    expect(retries(0, error)).toBe(false);
  });

  it.each([
    [500, true],
    [429, true],
    [403, false],
  ])("retries an auth request answered with %i: %s", (status, expected) => {
    expect(retries(0, new AuthClientError({ status }, "Failed"))).toBe(expected);
  });
});
