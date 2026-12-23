import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import { z } from "zod";

import { computePagination } from "./compute-pagination";
import { PageOverflowRedirect } from "./page-overflow-redirect";
import { pageParam, queryParam } from "./search-schema";

const renderList = async (options: { url: string; total: number; isFetching?: boolean }) => {
  const rootRoute = createRootRoute();
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/builds",
    validateSearch: z.object({ page: pageParam(), query: queryParam() }),
    component: () => {
      const { page, query } = listRoute.useSearch();
      return (
        <>
          <PageOverflowRedirect
            page={page}
            safePage={computePagination(options.total, page).safePage}
            isFetching={options.isFetching ?? false}
            isPlaceholderData={false}
          />
          <p>
            page {page} of {query}
          </p>
        </>
      );
    },
  });
  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <p>home</p>,
  });
  const history = createMemoryHistory({ initialEntries: ["/", options.url], initialIndex: 1 });
  const router = createRouter({
    routeTree: rootRoute.addChildren([homeRoute, listRoute]),
    history,
  });
  // The default router type is the app's own; this one stands alone.
  render(<RouterProvider router={router as never} />);
  await screen.findByText(/^page/);
  return history;
};

describe(PageOverflowRedirect, () => {
  it("goes to the last page left, keeps the search, and replaces the history entry", async () => {
    const history = await renderList({
      url: "/builds?page=3&query=foo",
      total: 40,
    });

    await expect(screen.findByText("page 2 of foo")).resolves.toBeInTheDocument();
    act(() => {
      history.back();
    });
    await expect(screen.findByText("home")).resolves.toBeInTheDocument();
  });

  it("goes to page 1 when the only row of page 2 is gone", async () => {
    await renderList({ url: "/builds?page=2&query=foo", total: 20 });

    await expect(screen.findByText("page 1 of foo")).resolves.toBeInTheDocument();
  });

  it("waits while the count may still be the previous answer's", async () => {
    await renderList({ url: "/builds?page=3&query=foo", total: 40, isFetching: true });

    expect(screen.getByText("page 3 of foo")).toBeInTheDocument();
  });
});
