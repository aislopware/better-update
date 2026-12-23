import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { render } from "@testing-library/react";

import { ThemeContext } from "../../src/lib/theme-context-value";

const THEME = { theme: "light", resolvedTheme: "light", updateTheme: () => {} } as const;

/**
 * Renders one file route as the page of a small router, without the layouts and
 * guards above it. `context` stands in for what those would have loaded.
 */
export const renderRoute = (
  // Every file route has a type of its own; a test only needs the page mounted.
  route: { update: (options: never) => unknown },
  { path, url, context = {} }: { path: string; url: string; context?: Record<string, unknown> },
) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
  });
  const rootRoute = createRootRoute();
  const page = route.update({
    id: path,
    path,
    getParentRoute: () => rootRoute,
    beforeLoad: () => {},
  } as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([page] as never) as never,
    context: { queryClient, activeOrg: { id: "org-1", name: "Test Org" }, ...context } as never,
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeContext value={THEME}>
        <RouterProvider router={router as never} />
      </ThemeContext>
    </QueryClientProvider>,
  );
  return { queryClient };
};
