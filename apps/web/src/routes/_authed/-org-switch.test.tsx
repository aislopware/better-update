import { toastManager } from "@better-update/ui/components/toast";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { makeProject } from "../../../tests/helpers/fixtures";
import { mockFetch } from "../../../tests/helpers/mock-fetch";
import { ThemeProvider } from "../../lib/theme-context";
import { sessionQueryOptions } from "../../queries/auth";
import { Route as AuthedRoute } from "../_authed";
import { Route as AppRoute } from "./_app";
import { Route as ProjectsRoute } from "./_app/projects/index";

// The rail draws a canvas, which jsdom has none of, from data of its own.
const { activityModule } = vi.hoisted(() => ({
  activityModule: "../../components/shipping-activity",
}));
vi.mock(activityModule, () => ({
  ShippingActivityRail: () => <div />,
  useSeriesColors: () => ({ updates: "#000000", builds: "#111111" }),
}));

const { authClientModule, getSession, listOrgs, setActive, create } = vi.hoisted(() => ({
  authClientModule: "../../lib/auth-client",
  getSession: vi.fn<() => Promise<unknown>>(),
  listOrgs: vi.fn<() => Promise<unknown>>(),
  setActive: vi.fn<(input: { organizationId: string }) => Promise<unknown>>(),
  create: vi.fn<() => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { getSession, organization: { list: listOrgs, setActive, create } },
}));

const orgA = { id: "org-a", name: "Org Alpha", slug: "org-alpha" };
const orgB = { id: "org-b", name: "Org Beta", slug: "org-beta" };
const orgC = { id: "org-c", name: "Org Gamma", slug: "org-gamma" };
const ok = (data: unknown) => ({ data, error: null });

const projectsPage = (items: readonly unknown[]) =>
  Response.json({ items, total: items.length, page: 1, limit: 50 });

const openApp = async (
  listProjects: () => Response | Promise<Response> = () => projectsPage([]),
) => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mockFetch({
    "/api/projects": listProjects,
  });
  // Absent from jsdom; the sidebar's scroll area asks for it on a timer.
  Element.prototype.getAnimations = () => [];
  getSession.mockResolvedValue(
    ok({
      user: { id: "user-1", name: "Ada", email: "ada@example.com", role: "admin", approved: true },
      session: { id: "session-1", activeOrganizationId: orgA.id },
    }),
  );
  listOrgs.mockResolvedValue(ok([orgA, orgB]));
  setActive.mockResolvedValue(ok(null));

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: Outlet });
  const authedRoute = AuthedRoute.update({
    id: "/_authed",
    getParentRoute: () => rootRoute,
  } as never);
  const appRoute = AppRoute.update({ id: "/_app", getParentRoute: () => authedRoute } as never);
  const page = (path: string) =>
    createRoute({
      getParentRoute: () => appRoute as never,
      path,
      component: () => <p>Page {path}</p>,
    });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([
          page("/"),
          ProjectsRoute.update({
            id: "/projects/",
            path: "/projects/",
            getParentRoute: () => appRoute,
          } as never),
        ] as never) as never,
      ] as never) as never,
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  const trigger = await screen.findByRole("button", { name: "Switch organization" });
  expect(trigger).toHaveTextContent(orgA.name);

  // From here on the server cannot say which organization is active.
  getSession.mockResolvedValue({ data: null, error: { status: 503, message: "Try later" } });
  await userEvent.click(trigger);
  return queryClient;
};

/** The organization that the shell names, and the one its pages ask for. */
const expectActive = async (queryClient: QueryClient, org: typeof orgA) => {
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "Switch organization", hidden: true }),
    ).toHaveTextContent(org.name);
  });
  expect(queryClient.getQueryData(sessionQueryOptions.queryKey)?.session.activeOrganizationId).toBe(
    org.id,
  );
  expect(setActive).toHaveBeenCalledTimes(1);
  expect(setActive).toHaveBeenCalledWith(expect.objectContaining({ organizationId: org.id }));
};

describe("the active organization when the session cannot be read again", () => {
  it("is the one that was switched to", async () => {
    const queryClient = await openApp();
    await userEvent.click(await screen.findByRole("menuitem", { name: /Org Beta/u }));
    await expectActive(queryClient, orgB);
  });

  it("is the one that was just created", async () => {
    const queryClient = await openApp();
    create.mockResolvedValue(ok(orgC));
    listOrgs.mockResolvedValue(ok([orgA, orgB, orgC]));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Create organization" }));
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Organization name" }),
      orgC.name,
    );
    await userEvent.click(screen.getByRole("button", { name: "Create organization" }));
    await expectActive(queryClient, orgC);
  });

  it("stays the same when one is created that cannot be activated", async () => {
    const addToast = vi.spyOn(toastManager, "add");
    const queryClient = await openApp();
    create.mockResolvedValue(ok(orgC));
    listOrgs.mockResolvedValue(ok([orgA, orgB, orgC]));
    setActive.mockRejectedValue(new TypeError("Failed to fetch"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Create organization" }));
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Organization name" }),
      orgC.name,
    );
    await userEvent.click(screen.getByRole("button", { name: "Create organization" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(addToast.mock.calls).toStrictEqual([
      [expect.objectContaining({ title: "Organization created", variant: "success" })],
    ]);
    expect(
      queryClient.getQueryData(sessionQueryOptions.queryKey)?.session.activeOrganizationId,
    ).toBe(orgA.id);
    await userEvent.click(screen.getByRole("button", { name: "Switch organization" }));
    await expect(
      screen.findByRole("menuitem", { name: /Org Gamma/u }),
    ).resolves.toBeInTheDocument();
  });

  it("stays the same when the switch itself fails", async () => {
    const queryClient = await openApp();
    setActive.mockRejectedValue(new TypeError("Failed to fetch"));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Org Beta/u }));
    await waitFor(() => {
      expect(setActive).toHaveBeenCalledTimes(1);
    });
    expect(
      queryClient.getQueryData(sessionQueryOptions.queryKey)?.session.activeOrganizationId,
    ).toBe(orgA.id);
  });
});

describe("switching organizations on the projects page", () => {
  it("does not show the projects of the one before while the next ones load", async () => {
    const listProjects = vi.fn<() => Response | Promise<Response>>(() =>
      projectsPage([makeProject({ name: "Alpha app" })]),
    );
    const queryClient = await openApp(listProjects);
    await expect(screen.findByText("Alpha app")).resolves.toBeInTheDocument();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    listProjects.mockImplementation(async () => {
      await promise;
      return projectsPage([makeProject({ name: "Beta app" })]);
    });

    await userEvent.click(await screen.findByRole("menuitem", { name: /Org Beta/u }));
    await expectActive(queryClient, orgB);
    expect(screen.queryByText("Alpha app")).not.toBeInTheDocument();

    resolve(undefined);
    await expect(screen.findByText("Beta app")).resolves.toBeInTheDocument();
  });
});
