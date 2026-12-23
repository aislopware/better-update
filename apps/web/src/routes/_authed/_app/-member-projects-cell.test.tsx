import {
  memberProjectMembershipsQueryKey,
  projectMembersQueryKey,
  projectsQueryKey,
} from "@better-update/api-client/react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { makeProject } from "../../../../tests/helpers/fixtures";
import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { ManageProjectsDialog } from "./-member-projects-cell";

const PROJECTS = [
  makeProject({ id: "proj-0", name: "Needle App", slug: "needle-app" }),
  ...Array.from({ length: 8 }, (_, index) =>
    makeProject({
      id: `proj-${String(index + 1)}`,
      name: `Haystack ${String(index + 1)}`,
      slug: `haystack-${String(index + 1)}`,
    }),
  ),
];

const serveProjects = (request: Request): Response => {
  const query = new URL(request.url).searchParams.get("query") ?? "";
  const items = PROJECTS.filter((project) => project.name.toLowerCase().includes(query));
  return Response.json({ items, total: items.length, page: 1, limit: 100 });
};

const renderDialog = () =>
  renderWithQuery(
    <ManageProjectsDialog
      orgId="org-1"
      open
      target={{ id: "member-1", name: "Test User" }}
      summary={undefined}
      onClose={() => {}}
      onClosed={() => {}}
    />,
  );

describe(ManageProjectsDialog, () => {
  it("keeps the filter box and its focus while a search narrows the list", async () => {
    mockFetch({ "/api/projects": serveProjects });
    const warn = vi.spyOn(console, "warn");
    const user = userEvent.setup();
    renderDialog();
    await expect(screen.findAllByRole("checkbox")).resolves.toHaveLength(9);
    // Kumo warns about a checkbox it was given no name for.
    expect(warn).not.toHaveBeenCalled();

    const filter = screen.getByPlaceholderText("Filter projects…");
    await user.type(filter, "needle");
    await waitFor(() => {
      expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    });
    expect(filter).toHaveFocus();

    await user.clear(filter);
    await waitFor(() => {
      expect(screen.getAllByRole("checkbox")).toHaveLength(9);
    });
    expect(filter).toHaveFocus();
  });

  it("reports a failed project list instead of an organization without projects", async () => {
    mockFetch({ "/api/projects": () => new Response("", { status: 500 }) });
    const user = userEvent.setup();
    renderDialog();

    await expect(screen.findByRole("alert")).resolves.toHaveTextContent("Could not load projects.");
    expect(screen.queryByText("No projects in this organization yet.")).not.toBeInTheDocument();

    mockFetch({ "/api/projects": serveProjects });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await expect(screen.findAllByRole("checkbox")).resolves.toHaveLength(9);
    // The filter box only comes with the list, so the dialog itself holds focus.
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  it("returns to the filter box when a failed search is retried", async () => {
    mockFetch({ "/api/projects": serveProjects });
    const user = userEvent.setup();
    renderDialog();
    const filter = await screen.findByPlaceholderText("Filter projects…");

    mockFetch({ "/api/projects": () => new Response("", { status: 500 }) });
    await user.type(filter, "needle");
    await screen.findByRole("alert");

    mockFetch({ "/api/projects": serveProjects });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await expect(screen.findByText("Needle App")).resolves.toBeInTheDocument();
    expect(filter).toHaveFocus();
  });

  it("refreshes every project's member list when the org-wide role changes", async () => {
    mockFetch({
      "/api/projects": serveProjects,
      "PUT /api/members/member-1/all-projects": () =>
        Response.json({ principalId: "member-1", role: "developer" }),
    });
    const user = userEvent.setup();
    const { queryClient } = renderDialog();
    const stale = [
      memberProjectMembershipsQueryKey("org-1"),
      projectMembersQueryKey("proj-1"),
      projectMembersQueryKey("proj-2"),
    ];
    stale.forEach((queryKey) => {
      queryClient.setQueryData(queryKey, []);
    });

    await user.click(screen.getByRole("switch"));

    await waitFor(() => {
      expect(
        stale.map((queryKey) => queryClient.getQueryState(queryKey)?.isInvalidated),
      ).toStrictEqual([true, true, true]);
    });
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: projectsQueryKey("org-1") })
        .some((query) => query.state.isInvalidated),
    ).toBe(false);
  });
});
