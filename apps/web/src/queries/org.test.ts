// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";

import { membersQueryOptions } from "./org";

// The auth client keeps the `fetch` it finds when its module loads, so the stub
// has to be in place before the import above runs.
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<(input: string | URL | Request) => Promise<Response>>();
  vi.stubGlobal("fetch", mock);
  return mock;
});

/** Answers as the server does, which never puts more than 99 members in a page. */
const serveMembers = (total: number) => {
  const members = Array.from({ length: total }, (_unused, index) => ({ id: `member-${index}` }));
  fetchMock.mockImplementation(async (input) => {
    const { searchParams } = new URL(input instanceof Request ? input.url : input);
    const offset = Number(searchParams.get("offset"));
    const limit = Math.min(Number(searchParams.get("limit") ?? 99), 99);
    return Response.json({ members: members.slice(offset, offset + limit), total });
  });
  return members.map((member) => member.id);
};

describe(membersQueryOptions, () => {
  it.each([0, 1, 99, 100, 198, 201])("loads all of %i members", async (total) => {
    fetchMock.mockClear();
    const ids = serveMembers(total);

    const loaded = await new QueryClient().query(membersQueryOptions("org-1"));

    expect(loaded.map((member) => member.id)).toStrictEqual(ids);
    expect(fetchMock).toHaveBeenCalledTimes(Math.max(1, Math.ceil(total / 99)));
  });
});
