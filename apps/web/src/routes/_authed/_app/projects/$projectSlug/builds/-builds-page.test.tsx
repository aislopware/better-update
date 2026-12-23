import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";

import { mockFetch } from "../../../../../../../tests/helpers/mock-fetch";
import { Route as BuildsRoute } from "./index";

const build = {
  id: "build-1",
  projectId: "proj-1",
  platform: "ios",
  profile: "production",
  distribution: "development",
  runtimeVersion: "1.0.0",
  appVersion: "1.0.0",
  buildNumber: "42",
  bundleId: "com.example.app",
  gitRef: null,
  gitCommit: null,
  gitDirty: false,
  message: "Release build",
  metadataJson: "{}",
  fingerprintHash: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  artifact: null,
  installArtifact: null,
};

const never = async () => new Promise<Response>(() => {});
const listPage = () => Response.json({ items: [build], total: 1, page: 1, limit: 25 });

const renderPage = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      BuildsRoute.update({
        id: "/_authed/_app/projects/$projectSlug/builds/",
        path: "/projects/$projectSlug/builds",
        getParentRoute: () => rootRoute,
      } as never),
    ]),
    context: { activeOrg: { id: "org-1" }, project: { id: "proj-1", slug: "demo" } },
    history: createMemoryHistory({ initialEntries: ["/projects/demo/builds"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
};

describe("builds page", () => {
  it("asks for the list and the compatibility matrix together", async () => {
    const fetched = mockFetch({
      "/api/builds": never,
      "/api/builds/compatibility-matrix": never,
    });
    renderPage();

    await waitFor(() => {
      expect(fetched).toHaveBeenCalledTimes(2);
    });
  });

  it("shows the builds while the compatibility matrix is still loading", async () => {
    mockFetch({ "/api/builds": listPage, "/api/builds/compatibility-matrix": never });
    renderPage();

    await expect(screen.findByText("Release build")).resolves.toBeInTheDocument();
  });

  it("keeps the builds when the compatibility matrix fails", async () => {
    mockFetch({ "/api/builds": listPage });
    renderPage();

    await expect(screen.findByRole("button", { name: "Try again" })).resolves.toBeInTheDocument();
    expect(screen.getByText("Release build")).toBeInTheDocument();
  });
});
