import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SITE } from "../../../../lib/site-config";
import { accountsQueryOptions } from "../../../../queries/auth";
import { Route as ConnectionsRoute } from "./connections";

// Only the calls: how a failed one rejects stays the real code.
const { authClientModule, linkSocial, listAccounts, unlinkAccount } = vi.hoisted(() => ({
  authClientModule: "../../../../lib/auth-client",
  linkSocial: vi.fn<(input: unknown) => Promise<unknown>>(),
  listAccounts: vi.fn<() => Promise<unknown>>(),
  unlinkAccount: vi.fn<(input: unknown) => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { linkSocial, listAccounts, unlinkAccount },
}));

const accountOf = (providerId: string) => ({ id: `account-${providerId}`, providerId });

const renderConnections = async (
  url: string,
  accounts: readonly ReturnType<typeof accountOf>[] = [],
) => {
  listAccounts.mockResolvedValue({ data: accounts, error: null });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
  });
  queryClient.setQueryData(accountsQueryOptions.queryKey, accounts as never);
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      ConnectionsRoute.update({
        id: "/_authed/_app/account/connections",
        path: "/account/connections",
        getParentRoute: () => rootRoute,
      } as never),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await screen.findByText("Google");
};

describe("connections page", () => {
  it("lists a provider this deployment has not set up only for an account that has it", async () => {
    vi.spyOn(SITE, "socialLogin", "get").mockReturnValue({ github: false, google: true });
    await renderConnections("/account/connections");
    expect(screen.queryByText("GitHub")).not.toBeInTheDocument();
    cleanup();

    await renderConnections("/account/connections", [accountOf("github")]);
    expect(screen.getByText("GitHub")).toBeInTheDocument();
  });

  it.each([
    [0, "github"],
    [1, "google"],
  ])("connects provider %i, %s, and asks for a failed link to come back here", async (at, id) => {
    linkSocial.mockResolvedValue({ data: {}, error: null });
    await renderConnections("/account/connections");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    const connect = screen.getAllByRole("button", { name: "Connect" });
    expect(connect).toHaveLength(2);
    await userEvent.click(connect[at] ?? document.body);
    expect(linkSocial).toHaveBeenCalledWith({
      provider: id,
      callbackURL: "/account/connections",
      errorCallbackURL: "/account/connections",
    });
  });

  it("shows the only linked provider as connected, and no password without one", async () => {
    await renderConnections("/account/connections", [accountOf("google")]);
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Connect" })).toHaveLength(1);
    expect(screen.queryByText("Email & password")).not.toBeInTheDocument();
  });

  it("lists password sign-in for an account that has it", async () => {
    await renderConnections("/account/connections", [accountOf("credential")]);
    expect(screen.getByText("Email & password")).toBeInTheDocument();
  });

  it("keeps the page on screen while it reads the accounts again", async () => {
    unlinkAccount.mockResolvedValue({ data: { status: true }, error: null });
    await renderConnections("/account/connections", [accountOf("github"), accountOf("google")]);
    const reload = Promise.withResolvers<unknown>();
    listAccounts.mockReturnValue(reload.promise);

    const [disconnectGithub] = screen.getAllByRole("button", { name: "Disconnect" });
    await userEvent.click(disconnectGithub ?? document.body);
    await waitFor(() => {
      expect(listAccounts).toHaveBeenCalledTimes(1);
    });
    expect(unlinkAccount).toHaveBeenCalledWith({ accountId: "account-github" });
    expect(screen.getByText("Google")).toBeInTheDocument();

    reload.resolve({ data: [accountOf("google")], error: null });
    await expect(screen.findByRole("button", { name: "Connect" })).resolves.toBeInTheDocument();
  });

  it("offers to sign in again when the sign-in is too old to disconnect", async () => {
    unlinkAccount.mockResolvedValue({
      data: null,
      error: { code: "SESSION_NOT_FRESH", message: "Session is not fresh", status: 403 },
    });
    await renderConnections("/account/connections", [accountOf("github"), accountOf("google")]);

    const [disconnectGithub] = screen.getAllByRole("button", { name: "Disconnect" });
    await userEvent.click(disconnectGithub ?? document.body);
    await expect(
      screen.findByRole("button", { name: "Sign in again" }),
    ).resolves.toBeInTheDocument();
  });

  it.each([
    ["email_not_verified", /not verified at the provider/i],
    ["email_does_not_match", /different email address/i],
    ["account_already_linked_to_different_user", /already connected to another user/i],
    ["access_denied", /cancelled at the provider/i],
    ["unable_to_link_account", /did not finish/i],
    ["constructor", /did not finish/i],
  ])("explains the refusal %s in its own words", async (code, message) => {
    await renderConnections(
      `/account/connections?error=${code}&error_description=Call%20this%20number`,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(document.body).not.toHaveTextContent("Call this number");
  });
});
