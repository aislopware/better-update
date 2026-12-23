import { projectBySlugQueryOptions, projectsQueryOptions } from "@better-update/api-client/react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ProjectItem } from "@better-update/api-client/react";

import { makeProject } from "../../../tests/helpers/fixtures";
import { mockFetch } from "../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../tests/helpers/render-with-query";
import { DROPDOWN_FETCH_LIMIT } from "../../queries/constants";
import { ProjectSwitcher } from "./-project-switcher";

const recent = makeProject({ id: "proj-recent", name: "Recent App", slug: "recent-app" });
// Not in the recent list, like any project off the active first page.
const archived = makeProject({
  id: "proj-archived",
  name: "Archived App",
  slug: "archived-app",
  archivedAt: "2026-02-01T00:00:00Z",
});

const page = (items: readonly ProjectItem[]) => ({
  items,
  total: items.length,
  page: 1,
  limit: DROPDOWN_FETCH_LIMIT,
});

const renderSwitcher = (
  currentProjectSlug: string | undefined,
  seedCache: [readonly unknown[], unknown][] = [],
) =>
  renderWithQuery(<ProjectSwitcher orgId="org-1" currentProjectSlug={currentProjectSlug} />, {
    seedCache: [
      [projectsQueryOptions("org-1", { limit: DROPDOWN_FETCH_LIMIT }).queryKey, page([recent])],
      ...seedCache,
    ],
  });

describe(ProjectSwitcher, () => {
  it("names a project that is not in the recent list, and follows its rename", async () => {
    const { queryKey } = projectBySlugQueryOptions("org-1", archived.slug);
    const { queryClient } = renderSwitcher(archived.slug, [[queryKey, archived]]);

    expect(screen.getByRole("button", { name: "Archived App" })).toBeInTheDocument();

    queryClient.setQueryData(queryKey, { ...archived, name: "Renamed App" });
    await expect(screen.findByRole("button", { name: "Renamed App" })).resolves.toBeInTheDocument();
  });

  it("calls a project unknown only once its lookup failed", async () => {
    mockFetch({});
    renderSwitcher("no-such-app");

    expect(screen.getByRole("button", { name: "no-such-app" })).toBeInTheDocument();
    await expect(
      screen.findByRole("button", { name: "Unknown project" }),
    ).resolves.toBeInTheDocument();
  });

  it("sends one search for a typed word", async () => {
    const queries: (string | null)[] = [];
    mockFetch({
      "/api/projects": (request) => {
        queries.push(new URL(request.url).searchParams.get("query"));
        return Response.json(page([archived]));
      },
    });
    const user = userEvent.setup();
    renderSwitcher(undefined);

    await user.click(screen.getByRole("button", { name: "All Projects" }));
    await user.type(await screen.findByPlaceholderText("Search projects…"), "archived");
    expect(screen.getByText("Searching…")).toBeInTheDocument();

    await expect(screen.findByText("Archived App")).resolves.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Projects" })).toBeInTheDocument();
    expect(queries).toStrictEqual(["archived"]);
  });

  it("reports a failed search instead of an empty result", async () => {
    mockFetch({ "/api/projects": () => new Response("", { status: 500 }) });
    const user = userEvent.setup();
    renderSwitcher(undefined);

    await user.click(screen.getByRole("button", { name: "All Projects" }));
    await user.type(await screen.findByPlaceholderText("Search projects…"), "archived");

    await expect(screen.findByRole("alert")).resolves.toHaveTextContent("Could not load projects.");
    expect(screen.queryByText("No projects found.")).not.toBeInTheDocument();

    mockFetch({ "/api/projects": () => Response.json(page([archived])) });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(screen.getByText("Archived App")).toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText("Search projects…")).toHaveFocus();
  });
});
