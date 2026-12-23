import { getApiError } from "@better-update/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ErrorRouteComponent } from "@tanstack/react-router";

import { cacheEnvVaultKey, readCachedEnvVaultKey } from "../lib/env-vault/cache";
import { getRouter } from "../router";
import { Route as AuthedRoute } from "./_authed";
import { Route as AcceptInvitationRoute } from "./accept-invitation";

const { authClientModule, getSession, listOrgs, acceptInvitation } = vi.hoisted(() => ({
  authClientModule: "../lib/auth-client",
  getSession: vi.fn<() => Promise<unknown>>(),
  listOrgs: vi.fn<() => Promise<unknown>>(),
  acceptInvitation: vi.fn<() => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { getSession, organization: { list: listOrgs, acceptInvitation } },
}));

const VAULT = { vaultKey: new Uint8Array([1, 2, 3]), envVaultVersion: 1 };
const failed = { data: null, error: { status: 503, message: "Try later" } };
const noOrgs = { data: [], error: null };
const signedOut = { data: null, error: null };
const signedInAs = (sessionId: string) => ({
  data: { user: { email: "user@example.com", approved: true }, session: { id: sessionId } },
  error: null,
});

const PlainError: ErrorRouteComponent = ({ error }) => <p>Error: {getApiError(error)}</p>;

const open = (url: string, errorComponent: ErrorRouteComponent = PlainError) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute();
  const authedRoute = AuthedRoute.update({
    id: "/_authed",
    getParentRoute: () => rootRoute,
  } as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        createRoute({
          getParentRoute: () => authedRoute as never,
          path: "/home",
          component: () => <p>Home</p>,
        }),
      ] as never) as never,
      AcceptInvitationRoute.update({
        id: "/accept-invitation",
        path: "/accept-invitation",
        getParentRoute: () => rootRoute,
      } as never),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/auth/login",
        component: () => <p>Login page</p>,
      }),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [url] }),
    defaultErrorComponent: errorComponent,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
};

describe("pages behind a session", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    sessionStorage.clear();
    listOrgs.mockResolvedValue(noOrgs);
    acceptInvitation.mockReturnValue(Promise.withResolvers<unknown>().promise);
  });

  it.each(["/home", "/accept-invitation?id=invite-1"])(
    "shows an error, not the login page, when the session of %s cannot be read",
    async (url) => {
      getSession.mockResolvedValue(failed);
      open(url);
      await expect(screen.findByText("Error: Try later")).resolves.toBeInTheDocument();
      expect(screen.queryByText("Login page")).not.toBeInTheDocument();
    },
  );

  it.each(["/home", "/accept-invitation?id=invite-1"])(
    "sends a signed-out visitor of %s to the login page",
    async (url) => {
      getSession.mockResolvedValue(signedOut);
      open(url);
      await expect(screen.findByText("Login page")).resolves.toBeInTheDocument();
    },
  );

  it("tells the holder of an old invitation link that it was replaced or canceled", async () => {
    getSession.mockResolvedValue(signedInAs("session-a"));
    acceptInvitation.mockResolvedValue({
      data: null,
      error: { status: 400, code: "INVITATION_NOT_FOUND", message: "Invitation not found" },
    });
    open("/accept-invitation?id=invite-1");
    await expect(
      screen.findByText(/^This invitation was replaced, canceled/u),
    ).resolves.toBeInTheDocument();
  });

  it.each([
    ["session", "Failed to load session"],
    ["organizations", "Failed to load organizations"],
  ])("offers a retry when the connection drops while loading the %s", async (what, message) => {
    const { defaultErrorComponent } = getRouter().options;
    getSession.mockResolvedValue(signedInAs("session-a"));
    const dropped = what === "session" ? getSession : listOrgs;
    dropped.mockRejectedValue(new TypeError("Failed to fetch"));
    open("/home", defaultErrorComponent);
    await expect(screen.findByText(message)).resolves.toBeInTheDocument();
    expect(screen.queryByText(/TypeError/u)).not.toBeInTheDocument();

    dropped.mockResolvedValue(what === "session" ? signedInAs("session-a") : noOrgs);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect(screen.findByText("Home")).resolves.toBeInTheDocument();
  });

  it("shows an error when the organizations cannot be read", async () => {
    getSession.mockResolvedValue(signedInAs("session-a"));
    listOrgs.mockResolvedValue(failed);
    open("/home");
    await expect(screen.findByText("Error: Try later")).resolves.toBeInTheDocument();
  });

  it("locks the env vault once the session is gone", async () => {
    cacheEnvVaultKey("org-1", VAULT);
    getSession.mockResolvedValue(signedOut);
    open("/home");
    await expect(screen.findByText("Login page")).resolves.toBeInTheDocument();
    expect(readCachedEnvVaultKey("org-1")).toBeNull();
  });

  it("does not hand an unlocked env vault to the next login", async () => {
    getSession.mockResolvedValue(signedInAs("session-a"));
    open("/home");
    await expect(screen.findByText("Home")).resolves.toBeInTheDocument();
    cacheEnvVaultKey("org-1", VAULT);

    getSession.mockResolvedValue(signedInAs("session-b"));
    open("/home");
    await waitFor(() => {
      expect(screen.getAllByText("Home")).toHaveLength(2);
    });
    expect(readCachedEnvVaultKey("org-1")).toBeNull();
  });
});
