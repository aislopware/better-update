// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";

import { AuthClientError } from "../lib/auth-client";
import {
  accountsQueryOptions,
  orgsQueryOptions,
  passkeysQueryOptions,
  sessionQueryOptions,
  sessionsQueryOptions,
} from "./auth";
import { membersQueryOptions } from "./org";

// The auth client keeps the `fetch` it finds when its module loads, so the stub
// has to be in place before the imports above run.
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<() => Promise<Response>>();
  vi.stubGlobal("fetch", mock);
  return mock;
});

const answer = (status: number, body: unknown) => {
  fetchMock.mockImplementation(async () => Response.json(body, { status }));
};

const loadWith = async (load: (queryClient: QueryClient) => Promise<unknown>) =>
  load(new QueryClient({ defaultOptions: { queries: { retry: false } } }));

const loaders: [string, (queryClient: QueryClient) => Promise<unknown>][] = [
  ["session", async (client) => client.query(sessionQueryOptions)],
  ["organizations", async (client) => client.query(orgsQueryOptions)],
  ["accounts", async (client) => client.query(accountsQueryOptions)],
  ["sessions", async (client) => client.query(sessionsQueryOptions)],
  ["passkeys", async (client) => client.query(passkeysQueryOptions)],
  ["members", async (client) => client.query(membersQueryOptions("org-1"))],
];

describe("auth loaders", () => {
  it.each(loaders)("rejects a failed %s request instead of caching nothing", async (_, load) => {
    answer(500, { message: "Database is down" });
    await expect(loadWith(load)).rejects.toMatchObject({
      message: "Database is down",
      status: 500,
    });

    answer(429, null);
    await expect(loadWith(load)).rejects.toMatchObject({
      message: expect.stringContaining("Failed to load"),
      status: 429,
    });
  });

  it.each(loaders)("rejects a %s request that got no answer", async (_, load) => {
    const cause = new TypeError("Failed to fetch");
    fetchMock.mockRejectedValue(cause);
    const loading = loadWith(load);
    await expect(loading).rejects.toBeInstanceOf(AuthClientError);
    await expect(loading).rejects.toMatchObject({
      message: expect.stringContaining("Failed to load"),
      status: undefined,
      isTransient: true,
      cause,
    });
  });

  it("reads a successful empty answer as signed out", async () => {
    answer(200, null);
    await expect(loadWith(async (client) => client.query(sessionQueryOptions))).resolves.toBeNull();
  });

  it("has no passkeys where the server does not offer them", async () => {
    answer(404, null);
    await expect(
      loadWith(async (client) => client.query(passkeysQueryOptions)),
    ).resolves.toStrictEqual([]);
  });

  it("asks for a new sign-in when the session is too old to list the others", async () => {
    answer(403, { code: "SESSION_NOT_FRESH", message: "Session is not fresh" });
    await expect(
      loadWith(async (client) => client.query(sessionsQueryOptions)),
    ).resolves.toStrictEqual({ needsSignIn: true, sessions: [] });
  });
});
