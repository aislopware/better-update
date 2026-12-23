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

import { cacheEnvVaultKey, readCachedEnvVaultKey } from "../../lib/env-vault/cache";
import { Route as CliLoginRoute } from "./cli-login";

const { authClientModule, generate, setActive, signOut } = vi.hoisted(() => ({
  authClientModule: "../../lib/auth-client",
  generate: vi.fn<() => Promise<unknown>>(),
  setActive: vi.fn<(params: { organizationId: string }) => Promise<unknown>>(),
  signOut: vi.fn<() => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { oneTimeToken: { generate }, organization: { setActive }, signOut },
}));

const CALLBACK = "http://127.0.0.1:4321/callback";
const SEARCH = `?callbackUrl=${encodeURIComponent(CALLBACK)}`;

const signedIn = (activeOrganizationId: string | null) => ({
  user: { id: "user-1" },
  session: { activeOrganizationId },
});

const renderCliLogin = async ({
  search = SEARCH,
  session = signedIn("org-1"),
}: {
  search?: string;
  session?: ReturnType<typeof signedIn> | null;
} = {}) => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["auth", "orgs"], [{ id: "org-1" }, { id: "org-2" }]);
  const context = { queryClient, session };
  const rootRoute = createRootRouteWithContext<typeof context>()();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      CliLoginRoute.update({
        id: "/auth/cli-login",
        path: "/auth/cli-login",
        getParentRoute: () => rootRoute,
      } as never),
      createRoute({ path: "/auth/login", getParentRoute: () => rootRoute }),
    ]),
    context,
    history: createMemoryHistory({
      initialEntries: [`/auth/cli-login${search}`],
    }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
};

beforeEach(() => {
  generate.mockReset();
  setActive.mockReset();
  signOut.mockReset();
});

describe("cli login page", () => {
  it("offers a new sign-in, which comes back here for the same organization, when this one is too old", async () => {
    generate.mockResolvedValue({ data: null, error: { code: "SESSION_NOT_FRESH", message: "" } });
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const assign = vi.fn<(url: string) => void>();
    vi.stubGlobal("location", {
      assign,
      origin: "http://localhost",
      pathname: "/auth/cli-login",
      search: SEARCH,
    });
    cacheEnvVaultKey("org-1", { vaultKey: new Uint8Array([1, 2, 3]), envVaultVersion: 1 });
    await renderCliLogin({ session: signedIn("org-2") });

    const button = await screen.findByRole("button", { name: "Sign in again" });
    expect(signOut).not.toHaveBeenCalled();
    await userEvent.click(button);

    await vi.waitFor(() => {
      expect(assign).toHaveBeenCalledTimes(1);
    });
    expect(signOut).toHaveBeenCalledTimes(1);
    const target = new URL(assign.mock.calls[0]?.[0] ?? "", "http://localhost");
    expect(target.pathname).toBe("/auth/login");
    expect(target.searchParams.get("redirectTo")).toBe(`/auth/cli-login${SEARCH}&org=org-2`);
    // The page load that follows keeps `sessionStorage`.
    expect(readCachedEnvVaultKey("org-1")).toBeNull();
  });

  it("logs the CLI in to the organization the address names, not the one the new session starts in", async () => {
    setActive.mockResolvedValue({ data: {}, error: null });
    // Stops the page before the redirect to the CLI, which jsdom cannot follow.
    generate.mockResolvedValue({ data: null, error: { message: "Stopped here" } });
    await renderCliLogin({ search: `${SEARCH}&org=org-2` });

    await expect(screen.findByText("Stopped here")).resolves.toBeInTheDocument();
    expect(setActive.mock.calls.map(([params]) => params.organizationId)).toStrictEqual(["org-2"]);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(setActive.mock.invocationCallOrder[0]).toBeLessThan(
      generate.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("logs the CLI in to no other organization when the switch fails", async () => {
    setActive.mockResolvedValue({ data: null, error: { message: "Switch refused", status: 500 } });
    await renderCliLogin({ search: `${SEARCH}&org=org-2` });

    await expect(screen.findByText("Switch refused")).resolves.toBeInTheDocument();
    expect(screen.getByText("CLI login failed")).toBeInTheDocument();
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([
    ["is the active one", "org-1"],
    ["is not one of the user's", "org-9"],
  ])("switches nothing when the organization in the address %s", async (_case, org) => {
    generate.mockResolvedValue({ data: null, error: { message: "Stopped here" } });
    await renderCliLogin({ search: `${SEARCH}&org=${org}` });

    await expect(screen.findByText("Stopped here")).resolves.toBeInTheDocument();
    expect(setActive).not.toHaveBeenCalled();
  });

  it("selects the first organization for a session without one", async () => {
    setActive.mockResolvedValue({ data: {}, error: null });
    generate.mockResolvedValue({ data: null, error: { message: "Stopped here" } });
    await renderCliLogin({ session: signedIn(null) });

    await expect(screen.findByText("Stopped here")).resolves.toBeInTheDocument();
    expect(setActive.mock.calls.map(([params]) => params.organizationId)).toStrictEqual(["org-1"]);
  });

  it("keeps the organization in the address through the login page", async () => {
    const router = await renderCliLogin({ search: `${SEARCH}&org=org-2`, session: null });

    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe("/auth/login");
    });
    expect({ ...router.state.location.search }).toStrictEqual({
      redirectTo: `/auth/cli-login${SEARCH}&org=org-2`,
    });
  });

  it("shows any other refusal as it is", async () => {
    generate.mockResolvedValue({
      data: null,
      error: { code: "BROWSER_SIGN_IN_REQUIRED", message: "Only your own browser sign-in" },
    });
    await renderCliLogin();

    await expect(screen.findByText("CLI login failed")).resolves.toBeInTheDocument();
    expect(screen.getByText("Only your own browser sign-in")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign in again" })).not.toBeInTheDocument();
  });
});
