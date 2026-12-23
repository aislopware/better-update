import { useMountEffect } from "@better-update/react-hooks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { makeOrg, makeSession } from "../../../tests/helpers/fixtures";
import { mockFetch } from "../../../tests/helpers/mock-fetch";
import { ThemeProvider } from "../../lib/theme-context";
import { orgsQueryOptions, sessionQueryOptions } from "../../queries/auth";
import { getRouter } from "../../router";
import { Route as AuthedRoute } from "../_authed";
import { Route as AppRoute } from "./_app";

// Before the routes below are given other parents.
const { defaultRemountDeps } = getRouter().options;

const Page = ({ onMount }: { onMount: () => void }) => {
  useMountEffect(onMount);
  return <input aria-label="Name" />;
};

const Broken = () => {
  throw new Error("This page failed");
};

const openApp = async (path: string) => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mockFetch({
    "/api/projects": () => Response.json({ items: [], total: 0, page: 1, limit: 50 }),
  });
  // Absent from jsdom; the sidebar's scroll area asks for it on a timer.
  Element.prototype.getAnimations = () => [];
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(
    sessionQueryOptions.queryKey,
    makeSession({ user: { approved: true } as never }) as never,
  );
  queryClient.setQueryData(orgsQueryOptions.queryKey, [makeOrg()] as never);

  const mounted = vi.fn<() => void>();
  const slow = Promise.withResolvers<undefined>();
  const rootRoute = createRootRoute();
  const authedRoute = AuthedRoute.update({
    id: "/_authed",
    getParentRoute: () => rootRoute,
  } as never);
  const appRoute = AppRoute.update({ id: "/_app", getParentRoute: () => authedRoute } as never);
  const page = (options: object) =>
    createRoute({ getParentRoute: () => appRoute as never, ...options } as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([
          page({ path: "/items/$itemId", component: () => <Page onMount={mounted} /> }),
          page({ path: "/broken", component: Broken }),
          page({
            path: "/slow",
            beforeLoad: async () => slow.promise,
            component: () => <p>Slow page</p>,
          }),
        ] as never) as never,
      ] as never) as never,
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultRemountDeps: defaultRemountDeps as never,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Switch organization" });
  const navigate = async (to: string) => {
    await act(async () => {
      await router.navigate({ to: to as never });
    });
  };
  return { mounted, slow, navigate };
};

describe("the page area while navigating", () => {
  it("leaves the old page alone until the next one is ready", async () => {
    const { mounted, slow, navigate } = await openApp("/items/one");
    await userEvent.type(await screen.findByLabelText("Name"), "Draft");
    const arrived = navigate("/slow");
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(screen.getByLabelText("Name")).toHaveValue("Draft");
    expect(mounted).toHaveBeenCalledTimes(1);

    slow.resolve(undefined);
    await arrived;
    expect(screen.getByText("Slow page")).toBeInTheDocument();
  });

  it("starts a page afresh for another item, but not for another search", async () => {
    const { mounted, navigate } = await openApp("/items/one");
    await userEvent.type(await screen.findByLabelText("Name"), "Draft");

    await navigate("/items/one?tab=2");
    expect(screen.getByLabelText("Name")).toHaveValue("Draft");

    await navigate("/items/two");
    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(mounted).toHaveBeenCalledTimes(2);
  });

  it("does not carry the error of one page over to the next", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { navigate } = await openApp("/broken");
    await expect(screen.findByText("This page failed")).resolves.toBeInTheDocument();

    await navigate("/items/one");

    await expect(screen.findByLabelText("Name")).resolves.toBeInTheDocument();
    expect(screen.queryByText("This page failed")).not.toBeInTheDocument();
  });
});
