import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouteContext,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";

/**
 * A layout that stays mounted across a navigation must never render without the
 * context its own `beforeLoad` returned. TanStack Router used to publish the
 * incoming matches before it had computed their context whenever a route showed
 * its pending component at once (`pendingMs: 0`), so `_authed` and `_app` could
 * render against an empty context. The final state is right either way, so this
 * records every render in between.
 */

const BEFORE_LOAD_MS = 20;

const recordOuterContext = vi.fn<(context: unknown) => void>();
const recordInnerContext = vi.fn<(context: unknown) => void>();
const recordRouteError = vi.fn<(error: unknown) => void>();

const recordedContexts = (record: typeof recordOuterContext): unknown[] =>
  record.mock.calls.map(([context]) => context);

const wait = async (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  setTimeout(() => {
    resolve(undefined);
  }, ms);
  await promise;
};

const OuterLayout = () => {
  recordOuterContext(useRouteContext({ strict: false }));
  return <Outlet />;
};

const InnerLayout = () => {
  recordInnerContext(useRouteContext({ strict: false }));
  return <Outlet />;
};

const RouteError = ({ error }: { error: unknown }) => {
  recordRouteError(error);
  return <div>route error</div>;
};

const createTestRouter = (loadPageB: () => Promise<void>) => {
  const rootRoute = createRootRoute();
  const outerRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "outer",
    beforeLoad: async () => {
      await wait(BEFORE_LOAD_MS);
      return { outerValue: "outer" };
    },
    component: OuterLayout,
  });
  const innerRoute = createRoute({
    getParentRoute: () => outerRoute,
    id: "inner",
    beforeLoad: async () => {
      await wait(BEFORE_LOAD_MS);
      return { innerValue: "inner" };
    },
    component: InnerLayout,
  });
  const pageA = createRoute({
    getParentRoute: () => innerRoute,
    path: "/a",
    component: () => <div>page a</div>,
  });
  const pageB = createRoute({
    getParentRoute: () => innerRoute,
    path: "/b",
    pendingMs: 0,
    pendingMinMs: 0,
    pendingComponent: () => <div>pending b</div>,
    loader: loadPageB,
    component: () => <div>page b</div>,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      outerRoute.addChildren([innerRoute.addChildren([pageA, pageB])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/a"] }),
    defaultErrorComponent: RouteError,
  });
};

describe("layout context during a pending navigation", () => {
  it("keeps every mounted layout on a complete context in every render", async () => {
    const pageBData = Promise.withResolvers<undefined>();
    const router = createTestRouter(async () => {
      await pageBData.promise;
    });
    render(<RouterProvider router={router} />);
    await expect(screen.findByText("page a")).resolves.toBeInTheDocument();
    recordOuterContext.mockClear();
    recordInnerContext.mockClear();

    act(() => {
      // Not `router.navigate`: its `to` only accepts the app's registered routes.
      router.history.push("/b");
    });
    await expect(screen.findByText("pending b")).resolves.toBeInTheDocument();
    pageBData.resolve(undefined);
    await expect(screen.findByText("page b")).resolves.toBeInTheDocument();

    const outerContexts = recordedContexts(recordOuterContext);
    const innerContexts = recordedContexts(recordInnerContext);
    expect(outerContexts).not.toHaveLength(0);
    expect(innerContexts).not.toHaveLength(0);
    expect(outerContexts).toStrictEqual(outerContexts.map(() => ({ outerValue: "outer" })));
    expect(innerContexts).toStrictEqual(
      innerContexts.map(() => ({ outerValue: "outer", innerValue: "inner" })),
    );
    expect(recordRouteError).not.toHaveBeenCalled();
  });
});
