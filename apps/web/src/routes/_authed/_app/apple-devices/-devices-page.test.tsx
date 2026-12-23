import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../../../tests/helpers/mock-fetch";
import { Route as DevicesRoute } from "./index";

const device = {
  id: "device-1",
  organizationId: "org-1",
  appleTeamId: "team-1",
  identifier: "00008030-001c45663c90802e",
  name: "QA phone",
  model: "iPhone14,2",
  deviceClass: "IPHONE",
  enabled: true,
  appleDevicePortalId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const renderPage = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      DevicesRoute.update({
        id: "/_authed/_app/apple-devices/",
        path: "/apple-devices",
        getParentRoute: () => rootRoute,
        beforeLoad: () => {},
      } as never),
    ]),
    context: { queryClient, activeOrg: { id: "org-1" } },
    history: createMemoryHistory({ initialEntries: ["/apple-devices"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { queryClient };
};

describe("apple devices page", () => {
  it("shows the devices while the teams and the invites are still loading", async () => {
    const pending = async () => new Promise<Response>(() => {});
    mockFetch({
      "/api/devices": () => Response.json({ items: [device], total: 1, page: 1, limit: 25 }),
      "/api/apple-teams": pending,
      "/api/devices/registration-requests": pending,
    });
    renderPage();

    await expect(screen.findByText("QA phone")).resolves.toBeInTheDocument();
  });

  it("asks for everything it shows without waiting for a first answer", async () => {
    const fetched = mockFetch({
      "/api/devices": async () => new Promise<Response>(() => {}),
      "/api/apple-teams": async () => new Promise<Response>(() => {}),
      "/api/devices/registration-requests": async () => new Promise<Response>(() => {}),
    });
    renderPage();

    await vi.waitFor(() => {
      expect(fetched).toHaveBeenCalledTimes(4);
    });
  });

  it("keeps the rename dialog open when its device moves to the next page", async () => {
    let items = [device];
    mockFetch({
      "/api/devices": () => Response.json({ items, total: 1, page: 1, limit: 25 }),
      "/api/apple-teams": () => Response.json({ items: [] }),
      "/api/devices/registration-requests": () => Response.json({ items: [] }),
    });
    const user = userEvent.setup();
    const { queryClient } = renderPage();
    await user.click(await screen.findByRole("button", { name: "Actions for QA phone" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename device" }));
    await user.type(await screen.findByLabelText("Name"), " draft");

    items = [{ ...device, id: "device-2", name: "New tablet" }];
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await expect(screen.findByText("New tablet")).resolves.toBeInTheDocument();

    expect(screen.getByLabelText("Name")).toHaveValue("QA phone draft");
  });
});
