import {
  configureApiBaseUrl,
  getApiError,
  getTypedApiError,
  isTransientApiError,
  runApi,
} from "@better-update/api-client";

const answer = (respond: () => Promise<Response> | Response) => {
  const fetchMock = vi.fn<(url: string | URL, init?: RequestInit) => Promise<Response>>(async () =>
    respond(),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const failure = async (respond: () => Promise<Response> | Response): Promise<unknown> => {
  answer(respond);
  return runApi((api) => api.environments.list()).then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
};

const emptyList = () => Response.json({ items: [] });

beforeEach(() => {
  configureApiBaseUrl("https://api.example.com");
});

describe(isTransientApiError, () => {
  it.each([503, 500, 429])("is true for a bare %i, and the text names no URL", async (status) => {
    const error = await failure(() => new Response("overloaded", { status }));
    expect(isTransientApiError(error)).toBe(true);
    expect(getApiError(error)).toBe(`The server returned an unexpected response (${status}).`);
    // Still tagged, so the router keeps the friendly panel over the stack dump.
    expect(getTypedApiError(error)).not.toBeNull();
  });

  it("is true for a lost connection", async () => {
    const error = await failure(() => {
      throw new TypeError("Failed to fetch");
    });
    expect(isTransientApiError(error)).toBe(true);
    expect(getApiError(error)).toContain("Could not reach the server");
    expect(getApiError(error)).not.toContain("https://");
  });

  it("is false for an error the API declares, which keeps its message", async () => {
    const error = await failure(() =>
      Response.json({ _tag: "Forbidden", message: "No access here" }, { status: 403 }),
    );
    expect(isTransientApiError(error)).toBe(false);
    expect(getTypedApiError(error)).toStrictEqual({ _tag: "Forbidden", message: "No access here" });
    expect(getApiError(error)).toBe("No access here");
  });

  it.each([
    ["an undeclared 404", () => new Response("not found", { status: 404 })],
    ["a success it cannot decode", () => Response.json({ items: "wrong" })],
  ])("is false for %s", async (_name, respond) => {
    expect(isTransientApiError(await failure(respond))).toBe(false);
  });
});

describe(runApi, () => {
  it("reuses one client until the base URL changes, with credentials on every request", async () => {
    const fetchMock = answer(emptyList);
    const clients: unknown[] = [];
    const list = async () =>
      runApi((api) => {
        clients.push(api);
        return api.environments.list();
      });

    await list();
    await list();
    configureApiBaseUrl("https://other.example.com");
    await list();

    expect(clients[1]).toBe(clients[0]);
    expect(clients[2]).not.toBe(clients[0]);
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).host)).toStrictEqual([
      "api.example.com",
      "api.example.com",
      "other.example.com",
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.credentials).toBe("include");
    }
  });

  it("still aborts the request through the caller's signal", async () => {
    const controller = new AbortController();
    answer(
      async () =>
        new Promise<Response>(() => {
          controller.abort();
        }),
    );
    await expect(
      runApi((api) => api.environments.list(), controller.signal),
    ).rejects.toBeInstanceOf(Error);
  });
});
