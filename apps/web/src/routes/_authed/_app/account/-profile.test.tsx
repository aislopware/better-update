import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouteContext,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { sessionQueryOptions } from "../../../../queries/auth";
import { Route as ProfileRoute } from "./profile";

const { authClientModule, getSession, updateUser } = vi.hoisted(() => ({
  authClientModule: "../../../../lib/auth-client",
  getSession: vi.fn<() => Promise<unknown>>(),
  updateUser: vi.fn<(input: unknown) => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { getSession, updateUser },
}));

const sessionOf = (name: string) => ({ user: { name, email: "user@example.com" }, session: {} });

const Layout = () => {
  const { session } = useRouteContext({ strict: false });
  return (
    <>
      <p>Signed in as {session?.user.name}</p>
      <Outlet />
    </>
  );
};

const renderProfile = async () => {
  getSession.mockResolvedValue({ data: sessionOf("Old name"), error: null });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute();
  // Reads the name once per navigation, as the layout with the page header does.
  const layoutRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "layout",
    beforeLoad: async () => ({
      session: await queryClient.query({ ...sessionQueryOptions, staleTime: "static" }),
    }),
    component: Layout,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      layoutRoute.addChildren([
        ProfileRoute.update({
          id: "/_authed/_app/account/profile",
          path: "/account/profile",
          getParentRoute: () => layoutRoute,
        } as never),
      ]),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ["/account/profile"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return screen.findByLabelText("Name");
};

describe("profile page", () => {
  it("updates the page header and stays on screen after a new name", async () => {
    updateUser.mockResolvedValue({ data: { status: true }, error: null });
    const input = await renderProfile();
    const reload = Promise.withResolvers<unknown>();
    getSession.mockReturnValue(reload.promise);

    await userEvent.clear(input);
    await userEvent.type(input, " New name ");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => {
      expect(getSession).toHaveBeenCalledTimes(2);
    });
    expect(updateUser).toHaveBeenCalledWith({ name: "New name" });
    // The very same field: the page was not replaced by its skeleton.
    expect(input).toBeInTheDocument();

    reload.resolve({ data: sessionOf("New name"), error: null });
    await expect(screen.findByText("Signed in as New name")).resolves.toBeInTheDocument();
    expect(input).toBeInTheDocument();
  });
});
