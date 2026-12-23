import { act, render, screen } from "@testing-library/react";
import { subDays, subHours } from "date-fns";

import { makeProject } from "../../../../../tests/helpers/fixtures";
import { mockFetch } from "../../../../../tests/helpers/mock-fetch";
import { renderRoute } from "../../../../../tests/helpers/render-route";
import { fireAndForget } from "../../../../lib/data-table";
import { ActivityCell, Route as ProjectsRoute, StructureCell, activityTone } from "./index";

// The rail draws a canvas, which jsdom has none of, from data of its own.
const { activityModule } = vi.hoisted(() => ({
  activityModule: "../../../../components/shipping-activity",
}));
vi.mock(activityModule, () => ({
  ShippingActivityRail: () => <div />,
  useSeriesColors: () => ({ updates: "#000000", builds: "#111111" }),
}));

describe(activityTone, () => {
  it("is success within 7 days", () => {
    expect(activityTone(subHours(new Date(), 5).toISOString())).toBe("success");
  });

  it("is undefined between 7 and 30 days", () => {
    expect(activityTone(subDays(new Date(), 14).toISOString())).toBeUndefined();
  });

  it("is muted beyond 30 days", () => {
    expect(activityTone(subDays(new Date(), 45).toISOString())).toBe("muted");
  });
});

describe(ActivityCell, () => {
  it("shows a success dot with the relative time for recently active projects", () => {
    const { container } = render(
      <ActivityCell
        project={makeProject({ lastActivityAt: subHours(new Date(), 5).toISOString() })}
      />,
    );
    expect(container.querySelector('[class*="bg-kumo-success"]')).not.toBeNull();
    expect(screen.getByText("5 hours ago")).toBeInTheDocument();
  });

  it("shows a muted dot for projects stale beyond 30 days", () => {
    const { container } = render(
      <ActivityCell
        project={makeProject({ lastActivityAt: subDays(new Date(), 45).toISOString() })}
      />,
    );
    expect(container.querySelector('[class*="bg-kumo-badge-neutral"]')).not.toBeNull();
    expect(container.querySelector('[class*="bg-kumo-success"]')).toBeNull();
  });

  it("renders plain relative time in the unremarkable middle band", () => {
    const { container } = render(
      <ActivityCell
        project={makeProject({ lastActivityAt: subDays(new Date(), 14).toISOString() })}
      />,
    );
    // No StatusDot at all — the dot spans are the only rounded-full elements.
    expect(container.querySelector('[class*="rounded-full"]')).toBeNull();
    expect(screen.getByText("14 days ago")).toBeInTheDocument();
  });

  it("keeps the archived badge for archived projects", () => {
    render(
      <ActivityCell
        project={makeProject({
          lastActivityAt: subDays(new Date(), 2).toISOString(),
          archivedAt: subDays(new Date(), 1).toISOString(),
        })}
      />,
    );
    expect(screen.getByText(/Archived/u)).toBeInTheDocument();
  });
});

describe(StructureCell, () => {
  it("renders combined branch and channel counts", () => {
    const { container } = render(
      <StructureCell project={makeProject({ branchCount: 5, channelCount: 1 })} />,
    );
    expect(container.textContent).toBe("5 branches · 1 channel");
  });

  it("singularizes branch and pluralizes channels", () => {
    const { container } = render(
      <StructureCell project={makeProject({ branchCount: 1, channelCount: 4 })} />,
    );
    expect(container.textContent).toBe("1 branch · 4 channels");
  });
});

describe("projects page", () => {
  const page = (items: readonly unknown[]) =>
    Response.json({ items, total: items.length, page: 1, limit: 20 });

  /** Answers the list by its status filter: an organization that is all archive, or empty. */
  const renderProjects = (byStatus: Record<string, () => Response | Promise<Response>>) => {
    mockFetch({
      "/api/projects": async (request) => {
        const status = new URL(request.url).searchParams.get("status") ?? "all";
        return byStatus[status]?.() ?? page([]);
      },
    });
    return renderRoute(ProjectsRoute, { path: "/projects", url: "/projects" });
  };

  /** The page as it stands once its only project went to the archive elsewhere in the app. */
  const archiveOnlyProject = async (archivedAnswer: () => Response | Promise<Response>) => {
    const project = makeProject({ name: "Demo app" });
    const answers = {
      active: () => page([project]),
      archived: (): Response | Promise<Response> => page([]),
    };
    const { queryClient } = renderProjects({
      active: () => answers.active(),
      archived: async () => answers.archived(),
    });
    await expect(screen.findByText("Demo app")).resolves.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    answers.active = () => page([]);
    answers.archived = archivedAnswer;
    act(() => {
      fireAndForget(queryClient.invalidateQueries({ queryKey: ["org", "org-1", "projects"] }));
    });
    await vi.waitFor(() => {
      expect(screen.queryByText("Demo app")).not.toBeInTheDocument();
    });
  };

  it("invites a first project when the organization has none", async () => {
    renderProjects({});

    await expect(screen.findByText("No projects yet")).resolves.toBeInTheDocument();
  });

  it("keeps the way to the archived projects when no active one is left", async () => {
    renderProjects({ archived: () => page([makeProject({ archivedAt: "2026-01-02T00:00:00Z" })]) });

    await expect(screen.findByText(/No active projects/u)).resolves.toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Status/u })).toBeInTheDocument();
  });

  it("does not call the organization empty before it knows about the archive", async () => {
    const archived = vi.fn<() => Promise<Response>>(async () => new Promise<Response>(() => {}));
    const active = vi.fn<() => Response>(() => page([]));
    renderProjects({ archived, active });

    await vi.waitFor(() => {
      expect(archived).toHaveBeenCalledTimes(1);
      expect(active).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    expect(screen.queryByText(/No active projects/u)).not.toBeInTheDocument();
  });

  it("falls back to the toolbar when the archive cannot be read", async () => {
    renderProjects({ archived: () => new Response("down", { status: 503 }) });

    await expect(screen.findByRole("button", { name: /Status/u })).resolves.toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
  });

  it("does not trust an archived count from before the last project was archived", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    await archiveOnlyProject(async () => promise);

    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    expect(screen.queryByText(/No active projects/u)).not.toBeInTheDocument();

    resolve(page([makeProject({ archivedAt: "2026-01-02T00:00:00Z" })]));

    await expect(screen.findByText(/No active projects/u)).resolves.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Status/u })).toBeInTheDocument();
  });

  it("keeps the toolbar when the archived count cannot be refreshed", async () => {
    await archiveOnlyProject(() => new Response("down", { status: 503 }));

    await expect(screen.findByText(/No active projects/u)).resolves.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Status/u })).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
  });

  it("draws no activity for a project when its series cannot be read", async () => {
    renderProjects({ active: () => page([makeProject({ name: "Demo app" })]) });

    await expect(screen.findByText("Demo app")).resolves.toBeInTheDocument();
    expect(screen.queryByLabelText(/updates and builds per day/u)).not.toBeInTheDocument();
  });
});
