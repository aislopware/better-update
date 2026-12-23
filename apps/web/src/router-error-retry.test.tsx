import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";

import { ErrorBoundary } from "./lib/error-boundary";
import { getRouter } from "./router";

const { defaultErrorComponent } = getRouter().options;

/** A query that fails the first time and then answers. */
const failingOnce = (name: string) => {
  const load = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new Error(`${name} is down`))
    .mockResolvedValue(`${name} loaded`);
  return { load, options: queryOptions({ queryKey: [name], queryFn: load }) };
};

const renderApp = () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const guard = failingOnce("guard");
  const page = failingOnce("page");
  const panel = failingOnce("panel");
  const other = queryOptions({ queryKey: ["other"], queryFn: async () => "other loaded" });

  const Page = () => <p>{useSuspenseQuery(page.options).data}</p>;
  const Panel = () => <p>{useSuspenseQuery(panel.options).data}</p>;
  const Other = () => <p>{useSuspenseQuery(other).data}</p>;

  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/guard",
        beforeLoad: async () => ({ answer: await queryClient.query(guard.options) }),
        component: () => <p>guarded page</p>,
      }),
      createRoute({ getParentRoute: () => rootRoute, path: "/page", component: Page }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/panel",
        component: () => (
          <ErrorBoundary>
            <Suspense fallback={null}>
              <Panel />
            </Suspense>
          </ErrorBoundary>
        ),
      }),
      createRoute({ getParentRoute: () => rootRoute, path: "/other", component: Other }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/other"] }),
    ...(defaultErrorComponent && { defaultErrorComponent }),
    defaultPendingComponent: () => null,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const goTo = (path: string) => {
    act(() => {
      router.history.push(path);
    });
  };
  return { goTo, guard, page, panel };
};

const tryAgain = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
};

describe("the error screen of a route", () => {
  it("runs a failed `beforeLoad` again", async () => {
    const { goTo, guard } = renderApp();
    goTo("/guard");
    await tryAgain();

    await expect(screen.findByText("guarded page")).resolves.toBeInTheDocument();
    expect(guard.load).toHaveBeenCalledTimes(2);
  });

  it("asks again for a failed suspense query", async () => {
    const { goTo, page } = renderApp();
    goTo("/page");
    await tryAgain();

    await expect(screen.findByText("page loaded")).resolves.toBeInTheDocument();
    expect(page.load).toHaveBeenCalledTimes(2);
  });

  it("does not come back after a visit to another page", async () => {
    const { goTo } = renderApp();
    goTo("/page");
    await expect(screen.findByRole("button", { name: "Try again" })).resolves.toBeInTheDocument();
    goTo("/other");
    await expect(screen.findByText("other loaded")).resolves.toBeInTheDocument();
    goTo("/page");

    await expect(screen.findByText("page loaded")).resolves.toBeInTheDocument();
  });
});

describe(ErrorBoundary, () => {
  it("asks again for a failed suspense query", async () => {
    const { goTo, panel } = renderApp();
    goTo("/panel");
    await tryAgain();

    await expect(screen.findByText("panel loaded")).resolves.toBeInTheDocument();
    expect(panel.load).toHaveBeenCalledTimes(2);
  });
});

describe("a chunk that fails to load", () => {
  it("is left to the code that imported it", () => {
    const event = new Event("vite:preloadError", { cancelable: true });
    globalThis.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
