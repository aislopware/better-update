import { memberProjectMembershipsQueryKey, meQueryKey } from "@better-update/api-client/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { makeMember } from "../../../../tests/helpers/fixtures";
import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { invitationsQueryOptions, membersQueryOptions } from "../../../queries/org";
import { Route as MembersRoute } from "./members";

const ORG_ID = "org-1";
const members = [
  makeMember(),
  makeMember({
    id: "member-2",
    userId: "user-2",
    role: "member",
    user: { id: "user-2", name: "Ada Lovelace", email: "ada@example.com" },
  }),
];
const me = {
  orgRole: "owner",
  canInviteMembers: true,
  canRemoveMembers: true,
  canManageMembers: true,
};

const open = (
  seed: readonly (readonly [readonly unknown[], unknown])[],
  initialEntry = "/members",
) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  seed.forEach(([key, data]) => {
    queryClient.setQueryData(key, data);
  });
  const rootRoute = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      MembersRoute.update({
        id: "/members",
        path: "/members",
        getParentRoute: () => rootRoute,
      } as never),
    ]),
    context: { queryClient, activeOrg: { id: ORG_ID, name: "Test Org" }, user: { id: "user-1" } },
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return queryClient;
};

describe("members page", () => {
  it("asks for everything at once", async () => {
    const { promise } = Promise.withResolvers<Response>();
    const fetchMock = mockFetch({});
    fetchMock.mockImplementation(async () => promise);
    const queryClient = open([]);

    // None of these gets an answer, so none can have waited for another.
    await waitFor(() => {
      expect(
        [
          membersQueryOptions(ORG_ID).queryKey,
          memberProjectMembershipsQueryKey(ORG_ID),
          invitationsQueryOptions(ORG_ID).queryKey,
          meQueryKey(ORG_ID),
        ].map((queryKey) => queryClient.getQueryState(queryKey)?.fetchStatus),
      ).toStrictEqual(["fetching", "fetching", "fetching", "fetching"]);
    });
  });

  it("names the member it is about to remove", async () => {
    mockFetch({});
    open([
      [membersQueryOptions(ORG_ID).queryKey, members],
      [memberProjectMembershipsQueryKey(ORG_ID), []],
      [invitationsQueryOptions(ORG_ID).queryKey, []],
      [meQueryKey(ORG_ID), me],
    ]);

    await userEvent.click(await screen.findByRole("button", { name: "Actions for Ada Lovelace" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove member" }));

    await expect(
      screen.findByRole("alertdialog", { name: "Remove member" }),
    ).resolves.toHaveTextContent("Remove Ada Lovelace from the organization?");
  });

  it("lets an owner leave while the search hides the other owner", async () => {
    mockFetch({});
    const [viewer] = members;
    const otherOwner = makeMember({
      id: "member-3",
      userId: "user-3",
      role: "owner",
      user: { id: "user-3", name: "Grace Hopper", email: "grace@example.com" },
    });
    open(
      [
        [membersQueryOptions(ORG_ID).queryKey, [{ ...viewer, role: "owner" }, otherOwner]],
        [memberProjectMembershipsQueryKey(ORG_ID), []],
        [invitationsQueryOptions(ORG_ID).queryKey, []],
        [meQueryKey(ORG_ID), me],
      ],
      `/members?query=${encodeURIComponent(viewer!.user.email)}`,
    );

    await userEvent.click(
      await screen.findByRole("button", { name: `Actions for ${viewer!.user.name}` }),
    );
    expect(screen.queryByText("Grace Hopper")).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole("menuitem", { name: "Leave organization" }));

    await expect(
      screen.findByRole("alertdialog", { name: "Leave Test Org?" }),
    ).resolves.toBeInTheDocument();
  });
});
