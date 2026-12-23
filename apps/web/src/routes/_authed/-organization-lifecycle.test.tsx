import { toastManager } from "@better-update/ui/components/toast";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { makeOrg, makeSession } from "../../../tests/helpers/fixtures";
import { ThemeProvider } from "../../lib/theme-context";
import { getRouter } from "../../router";
import { Route as AuthedRoute } from "../_authed";
import { Route as AcceptInvitationRoute } from "../accept-invitation";
import { Route as AppRoute } from "./_app";
import { EnvVaultUnlockDialog } from "./_app/environment-variables/-env-vault-unlock-dialog";
import { Route as SettingsRoute } from "./_app/settings/index";

import type { OrgResponse } from "../../../tests/helpers/fixtures";

// The auth client keeps the `fetch` it finds when its module loads, so the stub
// has to be in place before the imports above run.
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", mock);
  return mock;
});

// Before the routes below are given other parents.
const { defaultErrorComponent } = getRouter().options;

const orgA = makeOrg({ id: "org-a", name: "Org Alpha", slug: "org-alpha" });
const orgB = makeOrg({ id: "org-b", name: "Org Beta", slug: "org-beta" });

const me = {
  user: { id: "user-1", name: "Test User", email: "test@example.com" },
  activeOrganization: null,
  source: "session",
  actorEmail: "test@example.com",
  orgRole: "owner",
  projectRoles: {},
  canInviteMembers: true,
  canRemoveMembers: true,
  canManageMembers: true,
  canViewAuditLog: true,
  canViewCredentials: true,
  canViewDevices: true,
  canViewVaultAccess: true,
  canViewRobots: true,
  canManageOrgEnvVars: true,
  canManageOrgSettings: true,
};

const unavailable = () => Response.json({ message: "Try later" }, { status: 503 });

/**
 * The server as the console sees it. The session names the active organization
 * twice: `stored` is the record, and `cookie` is the copy that answers for five
 * minutes, which accepting an invitation and deleting do not renew.
 */
const startServer = (state: {
  orgs: OrgResponse[];
  stored: string | null;
  cookie: string | null;
  /** Paths that answer 503. */
  broken?: Set<string>;
  /** The recipient of the invitation belongs to Org Beta already. */
  alreadyMember?: boolean;
  /** The sign-in is too old to delete an organization or to add a passkey. */
  stale?: boolean;
}) => {
  const saved = vi.fn<(body: unknown) => void>();
  const activate = (id: string) => {
    state.stored = id;
    state.cookie = id;
    return Response.json({});
  };
  const routes: Record<string, (body: Record<string, string>, url: URL) => Response> = {
    "/api/auth/get-session": (_body, url) => {
      if (url.searchParams.get("disableCookieCache") === "true") {
        state.cookie = state.stored;
      }
      return Response.json(
        makeSession({
          user: { approved: true } as never,
          session: { activeOrganizationId: state.cookie },
        }),
      );
    },
    "/api/auth/organization/list": () => Response.json(state.orgs),
    "/api/auth/organization/set-active": (body) => activate(body["organizationId"] ?? ""),
    "/api/auth/organization/accept-invitation": () => {
      if (state.alreadyMember) {
        return Response.json(
          { code: "ALREADY_A_MEMBER", message: "Already a member", organizationId: orgB.id },
          { status: 409 },
        );
      }
      state.orgs = [...state.orgs, orgB];
      state.stored = orgB.id;
      return Response.json({ invitation: { id: "invite-1", organizationId: orgB.id } });
    },
    "/api/auth/sign-out": () => Response.json({ success: true }),
    "/api/auth/passkey/list-user-passkeys": () => Response.json([]),
    "/api/auth/passkey/generate-register-options": () =>
      Response.json({ code: "SESSION_NOT_FRESH", message: "Too old" }, { status: 403 }),
    "/api/auth/organization/delete": (body) => {
      if (state.stale) {
        return Response.json({ code: "SESSION_NOT_FRESH", message: "Too old" }, { status: 403 });
      }
      state.orgs = state.orgs.filter((org) => org.id !== body["organizationId"]);
      state.stored = null;
      return Response.json({});
    },
    "/api/organization": (body) => {
      saved(body);
      state.orgs = state.orgs.map((org) => (org.id === state.cookie ? { ...org, ...body } : org));
      return Response.json({
        ...state.orgs.find((org) => org.id === state.cookie),
        logoUrl: null,
      });
    },
    "/api/me": () => Response.json(me),
    "/api/projects": () => Response.json({ items: [], total: 0, page: 1, limit: 50 }),
  };
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    const text = await new Response(init?.body).text();
    if (state.broken?.has(url.pathname)) {
      return unavailable();
    }
    return (
      routes[url.pathname]?.(text ? JSON.parse(text) : {}, url) ??
      Response.json({}, { status: 404 })
    );
  });
  return { state, saved };
};

const listenAsOtherTab = () => {
  const channel = new BroadcastChannel("better-update-auth");
  const heard = vi.fn<(data: unknown) => void>();
  channel.addEventListener("message", (event: MessageEvent<unknown>) => {
    heard(event.data);
  });
  onTestFinished(() => {
    channel.close();
  });
  return heard;
};

const open = (path: string) => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // Absent from jsdom; the sidebar's scroll area asks for it on a timer.
  Element.prototype.getAnimations = () => [];
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute();
  const authedRoute = AuthedRoute.update({
    id: "/_authed",
    getParentRoute: () => rootRoute,
  } as never);
  const appRoute = AppRoute.update({ id: "/_app", getParentRoute: () => authedRoute } as never);
  const page = (parent: unknown, pagePath: string) =>
    createRoute({
      getParentRoute: () => parent as never,
      path: pagePath,
      component: () => <p>Page {pagePath}</p>,
    });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      AcceptInvitationRoute.update({
        id: "/accept-invitation",
        path: "/accept-invitation",
        getParentRoute: () => rootRoute,
      } as never),
      authedRoute.addChildren([
        page(authedRoute, "/onboarding"),
        appRoute.addChildren([
          page(appRoute, "/"),
          page(appRoute, "/projects"),
          createRoute({
            getParentRoute: () => appRoute as never,
            path: "/projects/$projectSlug/environment-variables",
            component: () => (
              <EnvVaultUnlockDialog
                orgId={orgB.id}
                onUnlocked={vi.fn<(vault: unknown) => void>()}
              />
            ),
          }),
          SettingsRoute.update({
            id: "/settings/",
            path: "/settings/",
            getParentRoute: () => appRoute,
          } as never),
        ] as never) as never,
      ] as never) as never,
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultErrorComponent: defaultErrorComponent as never,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { queryClient, router };
};

const expectShown = async (org: { name: string }) => {
  await waitFor(() => {
    expect(screen.getByRole("button", { name: "Switch organization" })).toHaveTextContent(org.name);
  });
};

const deleteOrganization = async (slug: string) => {
  await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
  await userEvent.type(await screen.findByLabelText(`Type ${slug} to confirm deletion`), slug);
  await userEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
};

describe("accepting an invitation as a member of another organization", () => {
  it("opens the console on the organization that was joined", async () => {
    const { state } = startServer({ orgs: [orgA], stored: orgA.id, cookie: orgA.id });
    const heard = listenAsOtherTab();
    open("/accept-invitation?id=invite-1");

    await expect(screen.findByText("Page /")).resolves.toBeInTheDocument();
    await expectShown(orgB);
    expect(state.cookie).toBe(orgB.id);
    await waitFor(() => {
      expect(heard).toHaveBeenCalledWith({ type: "org-changed", organizationId: orgB.id });
    });
  });

  it("opens the organization of an invitation whose recipient is already a member", async () => {
    const addToast = vi.spyOn(toastManager, "add");
    const { state } = startServer({
      orgs: [orgA, orgB],
      stored: orgA.id,
      cookie: orgA.id,
      alreadyMember: true,
    });
    open("/accept-invitation?id=invite-1");

    await expect(screen.findByText("Page /")).resolves.toBeInTheDocument();
    await expectShown(orgB);
    expect(state.cookie).toBe(orgB.id);
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith({
        title: "You are already a member of this organization",
        variant: "success",
      });
    });
  });

  it("does not call it a failure when only the switch fails", async () => {
    const { state } = startServer({
      orgs: [orgA],
      stored: orgA.id,
      cookie: orgA.id,
      broken: new Set(["/api/auth/organization/set-active"]),
    });
    open("/accept-invitation?id=invite-1");

    await expect(screen.findByText("Page /")).resolves.toBeInTheDocument();
    await expectShown(orgB);
    expect(state.cookie).toBe(orgB.id);
  });
});

describe("organization settings", () => {
  it("shows a new name at once and keeps the slug", async () => {
    const { saved } = startServer({ orgs: [orgA, orgB], stored: orgA.id, cookie: orgA.id });
    open("/settings");

    const name = await screen.findByRole("textbox", { name: "Organization name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Org Omega");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await expectShown({ name: "Org Omega" });
    expect(saved).toHaveBeenCalledWith({ name: "Org Omega", slug: orgA.slug });
    expect(screen.getByRole("textbox", { name: "URL slug" })).toHaveValue(orgA.slug);
  });

  it("leaves the page when its organization is deleted", async () => {
    startServer({ orgs: [orgA, orgB], stored: orgA.id, cookie: orgA.id });
    const heard = listenAsOtherTab();
    const { queryClient } = open("/settings");

    await deleteOrganization(orgA.slug);

    await expect(screen.findByText("Page /projects")).resolves.toBeInTheDocument();
    await expectShown(orgB);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(queryClient.getQueryCache().findAll({ queryKey: ["org", orgA.id] })).toHaveLength(0);
    });
    await waitFor(() => {
      expect(heard.mock.calls).toStrictEqual([[{ type: "org-changed", organizationId: orgB.id }]]);
    });
  });

  it("goes to onboarding when the last organization is deleted", async () => {
    startServer({ orgs: [orgA], stored: orgA.id, cookie: orgA.id });
    const heard = listenAsOtherTab();
    open("/settings");

    await deleteOrganization(orgA.slug);

    await expect(screen.findByText("Page /onboarding")).resolves.toBeInTheDocument();
    await waitFor(() => {
      expect(heard.mock.calls).toStrictEqual([[{ type: "org-changed", organizationId: null }]]);
    });
  });

  it("does not go on showing a deleted organization when the list cannot be read again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = new Set<string>();
    startServer({ orgs: [orgA, orgB], stored: orgA.id, cookie: orgA.id, broken });
    open("/settings");
    await expectShown(orgA);
    broken.add("/api/auth/organization/list");

    await deleteOrganization(orgA.slug);

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText(orgA.name)).not.toBeInTheDocument();
    broken.clear();
    await userEvent.click(retry);
    await expectShown(orgB);
  });
});

/** Presses the button, and returns the address that the next sign-in opens. */
const signInAgain = async (location: { pathname: string; search: string }) => {
  const button = await screen.findByRole("button", { name: "Sign in again" });
  const assign = vi.fn<(url: string) => void>();
  vi.stubGlobal("location", { ...location, assign });
  await userEvent.click(button);
  await waitFor(() => {
    expect(assign).toHaveBeenCalledTimes(1);
  });
  vi.unstubAllGlobals();
  cleanup();
  const login = new URL(assign.mock.calls[0]?.[0] ?? "", "http://localhost");
  return login.searchParams.get("redirectTo") ?? "";
};

describe("signing in again to add a passkey", () => {
  it("returns to the same page of the same organization", async () => {
    startServer({ orgs: [orgA, orgB], stored: orgB.id, cookie: orgB.id });
    open("/projects/demo/environment-variables?query=API");
    await userEvent.click(await screen.findByRole("button", { name: "Unlock env vault" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add a passkey" }));
    const returnTo = await signInAgain({
      pathname: "/projects/demo/environment-variables",
      search: "?query=API",
    });

    const { state } = startServer({ orgs: [orgA, orgB], stored: orgA.id, cookie: orgA.id });
    const { router } = open(returnTo);

    await expect(
      screen.findByRole("button", { name: "Unlock env vault" }),
    ).resolves.toBeInTheDocument();
    await expectShown(orgB);
    expect(state.cookie).toBe(orgB.id);
    expect(router.state.location.href).toBe("/projects/demo/environment-variables?query=API");
  });
});

describe("signing in again to delete an organization", () => {
  it("returns to that organization, not to the one the new session starts in", async () => {
    startServer({ orgs: [orgA, orgB], stored: orgB.id, cookie: orgB.id, stale: true });
    open("/settings");
    await deleteOrganization(orgB.slug);
    const returnTo = await signInAgain({ pathname: "/settings", search: "" });

    const { state } = startServer({ orgs: [orgA, orgB], stored: orgA.id, cookie: orgA.id });
    const { router } = open(returnTo);

    await expect(screen.findByRole("textbox", { name: "Organization name" })).resolves.toHaveValue(
      orgB.name,
    );
    await expectShown(orgB);
    expect(state.cookie).toBe(orgB.id);
    expect(router.state.location.href).toBe("/settings");
  });

  it("shows no other organization's settings to someone who is not a member", async () => {
    const { state } = startServer({ orgs: [orgA], stored: orgA.id, cookie: orgA.id });
    open(`/settings?org=${orgB.id}`);

    await expect(screen.findByText("Page /")).resolves.toBeInTheDocument();
    expect(state.cookie).toBe(orgA.id);
  });

  it("shows no other organization's settings when the switch fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = new Set(["/api/auth/organization/set-active"]);
    startServer({ orgs: [orgA, orgB], stored: orgA.id, cookie: orgA.id, broken });
    open(`/settings?org=${orgB.id}`);

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    broken.clear();
    await userEvent.click(retry);

    await expect(screen.findByRole("textbox", { name: "Organization name" })).resolves.toHaveValue(
      orgB.name,
    );
  });
});

describe("a tab whose cached session has expired", () => {
  it("loads again when the last organization is deleted in another tab", async () => {
    startServer({ orgs: [orgA], stored: orgA.id, cookie: orgA.id });
    const { queryClient } = open("/projects");
    await expectShown(orgA);
    queryClient.removeQueries({ queryKey: ["auth", "session"] });
    const assign = vi.fn<(url: string) => void>();
    vi.stubGlobal("location", { assign });
    const channel = new BroadcastChannel("better-update-auth");
    onTestFinished(() => {
      channel.close();
    });

    // eslint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no targetOrigin
    channel.postMessage({ type: "org-changed", organizationId: null });

    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/projects");
    });
  });
});
