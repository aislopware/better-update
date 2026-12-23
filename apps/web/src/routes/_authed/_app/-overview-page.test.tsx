import { invitationsQueryOptions } from "@better-update/api-client/react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { makeProject } from "../../../../tests/helpers/fixtures";
import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderRoute } from "../../../../tests/helpers/render-route";
import { Route as OverviewRoute } from "./index";

import type { ExtraMetric } from "../../../components/shipping-activity";

const { authClientModule, listMembers } = vi.hoisted(() => ({
  authClientModule: "../../../lib/auth-client",
  listMembers: vi.fn<() => Promise<unknown>>(),
}));
vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { organization: { listMembers } },
}));

// Draws a canvas, which jsdom has none of, from data of its own.
const { activityModule } = vi.hoisted(() => ({
  activityModule: "../../../components/shipping-activity",
}));
vi.mock(activityModule, () => ({
  ShippingActivityPanel: ({ extras }: { extras: readonly ExtraMetric[] }) => (
    <dl>
      {extras.map((extra) => (
        <div key={extra.label}>
          <dt>{extra.label}</dt>
          <dd aria-label={extra.label}>{extra.value}</dd>
        </div>
      ))}
    </dl>
  ),
}));

const entry = {
  id: "log-1",
  organizationId: "org-1",
  actorId: "user-1",
  actorEmail: "ada@example.com",
  action: "project.create",
  resourceType: "project",
  resourceId: "proj-1",
  metadata: null,
  source: "session",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const down = () => new Response("down", { status: 503 });

const me = {
  user: { id: "user-1", name: "Test User", email: "test@example.com" },
  activeOrganization: { id: "org-1", name: "Test Org", slug: "test-org", role: "admin" },
  source: "session",
  actorEmail: "test@example.com",
  orgRole: "admin",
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

const renderOverview = (routes: Parameters<typeof mockFetch>[0]) => {
  listMembers.mockResolvedValue({
    data: { members: [], total: 0 },
    error: null,
  });
  mockFetch({
    "/api/me": () => Response.json(me),
    "/api/projects": () => Response.json({ items: [makeProject()], total: 1, page: 1, limit: 1 }),
    ...routes,
  });
  return renderRoute(OverviewRoute, { path: "/", url: "/" });
};

describe("organization overview", () => {
  it("reports a failed activity request instead of an empty history, and tries again", async () => {
    const respond = vi
      .fn<() => Response>()
      .mockImplementationOnce(down)
      .mockImplementation(() => Response.json({ items: [entry], nextCursor: null }));
    renderOverview({
      "/api/audit-logs": respond,
      "/api/invitations": () => Response.json({ items: [] }),
    });
    const user = userEvent.setup();

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("No activity recorded yet.")).not.toBeInTheDocument();
    await user.click(retry);

    await expect(screen.findByText("ada@example.com")).resolves.toBeInTheDocument();
  });

  it("shows a dash when the open invitations cannot be counted", async () => {
    const { queryClient } = renderOverview({
      "/api/audit-logs": () => Response.json({ items: [], nextCursor: null }),
      "/api/invitations": down,
    });

    await vi.waitFor(() => {
      expect(queryClient.getQueryState(invitationsQueryOptions("org-1").queryKey)?.status).toBe(
        "error",
      );
    });
    await vi.waitFor(() => {
      expect(screen.getByLabelText("Pending invites")).toHaveTextContent("—");
    });
  });
});
