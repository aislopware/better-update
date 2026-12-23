import { buildQueryKey } from "@better-update/api-client/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { BuildWithArtifact } from "@better-update/api";

import { mockFetch } from "../../../../../../../tests/helpers/mock-fetch";
import { BuildDetailHeader } from "./-build-detail-header";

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
} satisfies BuildWithArtifact;

describe(BuildDetailHeader, () => {
  it("leaves the page of a deleted build and drops what it showed", async () => {
    const user = userEvent.setup();
    mockFetch({ "DELETE /api/builds/build-1": () => Response.json({ deleted: 1 }) });
    const queryClient = new QueryClient();
    queryClient.setQueryData(buildQueryKey("org-1", build.id), build);
    const rootRoute = createRootRoute();
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        createRoute({
          getParentRoute: () => rootRoute,
          path: "/projects/$projectSlug/builds",
          component: () => <h1>All builds</h1>,
        }),
        createRoute({
          getParentRoute: () => rootRoute,
          path: "/projects/$projectSlug/builds/$buildId",
          component: () => (
            <BuildDetailHeader build={build} orgId="org-1" projectId="proj-1" projectSlug="demo" />
          ),
        }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/projects/demo/builds/build-1"] }),
    });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Delete build" }));
    const dialog = screen.getByRole("alertdialog");
    await user.type(within(dialog).getByPlaceholderText("build-1"), "build-1");
    await user.click(within(dialog).getByRole("button", { name: "Delete permanently" }));

    await expect(screen.findByRole("heading", { name: "All builds" })).resolves.toBeInTheDocument();
    expect(queryClient.getQueryData(buildQueryKey("org-1", build.id))).toBeUndefined();
  });
});
