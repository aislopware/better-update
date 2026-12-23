import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Route as PendingApprovalRoute } from "./pending-approval";

const { authClientModule, getSession } = vi.hoisted(() => ({
  authClientModule: "../lib/auth-client",
  getSession: vi.fn<(options?: unknown) => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { getSession },
}));

const sessionOf = (approved: boolean) => ({
  data: { user: { email: "waiting@example.com", approved }, session: {} },
  error: null,
});

const renderPage = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()();
  const page = (path: string, text: string) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => <p>{text}</p> });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      PendingApprovalRoute.update({
        id: "/pending-approval",
        path: "/pending-approval",
        getParentRoute: () => rootRoute,
      } as never),
      page("/", "Dashboard"),
      page("/auth/login", "Login page"),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ["/pending-approval"] }),
    defaultErrorComponent: () => <p>Error screen</p>,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
};

describe("pending approval page", () => {
  it("lets the user in once a check finds the approval", async () => {
    getSession.mockResolvedValue(sessionOf(false));
    renderPage();
    const check = await screen.findByRole("button", { name: "Check again" });

    await userEvent.click(check);
    await expect(screen.findByText("Not approved yet.")).resolves.toBeInTheDocument();
    expect(getSession).toHaveBeenLastCalledWith({ query: { disableCookieCache: true } });

    getSession.mockResolvedValue(sessionOf(true));
    await userEvent.click(check);
    await expect(screen.findByText("Dashboard")).resolves.toBeInTheDocument();
  });

  it("shows the error screen, not the login page, when the session cannot be read", async () => {
    getSession.mockRejectedValue(new Error("Server unavailable"));
    renderPage();
    await expect(screen.findByText("Error screen")).resolves.toBeInTheDocument();
    expect(screen.queryByText("Login page")).not.toBeInTheDocument();
  });

  it("sends a signed-out visitor to the login page", async () => {
    getSession.mockResolvedValue({ data: null, error: null });
    renderPage();
    await expect(screen.findByText("Login page")).resolves.toBeInTheDocument();
  });
});
