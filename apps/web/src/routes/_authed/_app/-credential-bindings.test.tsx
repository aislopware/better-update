import { projectsQueryOptions } from "@better-update/api-client/react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ComponentProps } from "react";

import { makeProject } from "../../../../tests/helpers/fixtures";
import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { DROPDOWN_FETCH_LIMIT } from "../../../queries/constants";
import { BindingRowActions, BoundProjectsCell } from "./-credential-bindings";

const PROJECTS = [
  { id: "project-1", name: "My App" },
  { id: "project-2", name: "Other App" },
  { id: "project-3", name: "Third App" },
  { id: "project-4", name: "Fourth App" },
  { id: "project-5", name: "Fifth App" },
];

const seedProjects = (): [readonly unknown[], unknown][] => [
  [
    projectsQueryOptions("org-1", { limit: DROPDOWN_FETCH_LIMIT, status: "all" }).queryKey,
    { items: PROJECTS },
  ],
];

describe(BoundProjectsCell, () => {
  const renderCell = ({
    boundProjectIds = [],
    boundProjects = [],
    boundToAllProjects = false,
  }: Partial<ComponentProps<typeof BoundProjectsCell>>) =>
    renderWithQuery(
      <BoundProjectsCell
        boundProjectIds={boundProjectIds}
        boundProjects={boundProjects}
        boundToAllProjects={boundToAllProjects}
      />,
    );

  it("names the bound projects without any project list, and offers no verb", () => {
    renderCell({
      boundProjectIds: ["project-1", "project-2"],
      boundProjects: PROJECTS.slice(0, 2),
    });

    expect(screen.getByText("My App")).toBeInTheDocument();
    expect(screen.getByText("Other App")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows a muted hint when the credential is bound to no project", () => {
    renderCell({});

    expect(screen.getByText("Not bound to any project")).toBeInTheDocument();
  });

  it("collapses to a single All projects chip when bound org-wide", () => {
    renderCell({
      boundProjectIds: PROJECTS.map((project) => project.id),
      boundToAllProjects: true,
    });

    expect(screen.getByText("All projects")).toBeInTheDocument();
    expect(screen.queryByText("My App")).not.toBeInTheDocument();
  });

  it("counts the bound projects the server left unnamed", () => {
    renderCell({
      boundProjectIds: ["project-1", "hidden-1", "hidden-2"],
      boundProjects: PROJECTS.slice(0, 1),
    });

    expect(screen.getByText("My App")).toBeInTheDocument();
    expect(screen.getByText("and 2 projects you cannot open")).toBeInTheDocument();
  });

  it("caps visible chips and reveals the rest in a popover", async () => {
    const user = userEvent.setup();
    renderCell({
      boundProjectIds: PROJECTS.map((project) => project.id),
      boundProjects: PROJECTS,
    });

    expect(screen.getByText("My App")).toBeInTheDocument();
    expect(screen.getByText("Third App")).toBeInTheDocument();
    expect(screen.queryByText("Fifth App")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Show all 5 bound projects" }));

    await expect(screen.findByText("Fifth App")).resolves.toBeInTheDocument();
    expect(screen.getByText("Fourth App")).toBeInTheDocument();
  });
});

/** Opens the row menu and picks its one item. */
const openBindingsDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: /^Actions for / }));
  await user.click(await screen.findByRole("menuitem", { name: "Manage projects" }));
};

describe(BindingRowActions, () => {
  it("opens a dialog listing every project with its bound state", async () => {
    const warn = vi.spyOn(console, "warn");
    const user = userEvent.setup();
    renderWithQuery(
      <BindingRowActions
        orgId="org-1"
        resourceType="appleTeam"
        resourceId="team-1"
        resourceLabel="Acme Corp (ABCDE12345)"
        boundProjectIds={["project-1"]}
        boundToAllProjects={false}
      />,
      { seedCache: seedProjects() },
    );

    await openBindingsDialog(user);

    const checkboxes = await screen.findAllByRole("checkbox");
    expect(checkboxes).toHaveLength(5);
    expect(screen.getByRole("checkbox", { name: "My App" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("checkbox", { name: "Other App" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    // Kumo warns about a checkbox it was given no name for.
    expect(warn).not.toHaveBeenCalled();
  });

  it("can load the projects again after a failure", async () => {
    let isDown = true;
    mockFetch({
      "/api/projects": () =>
        isDown
          ? new Response("down", { status: 503 })
          : Response.json({
              items: [makeProject({ name: "My App" })],
              total: 1,
              page: 1,
              limit: DROPDOWN_FETCH_LIMIT,
            }),
    });
    const user = userEvent.setup();
    renderWithQuery(
      <BindingRowActions
        orgId="org-1"
        resourceType="appleTeam"
        resourceId="team-1"
        resourceLabel="the Apple team"
        boundProjectIds={[]}
        boundToAllProjects={false}
      />,
    );

    await openBindingsDialog(user);
    const retry = await screen.findByRole("button", { name: "Try again" });
    isDown = false;
    await user.click(retry);

    await expect(screen.findByRole("checkbox", { name: "My App" })).resolves.toBeInTheDocument();
  });

  // Drives 21 `userEvent` keystrokes across two searches, each re-rendering a
  // nine-row checklist. That lands at ~5.2s on a loaded CI runner — just past
  // the 5s default — and the timeout then surfaces on the *next* test, as the
  // abandoned `findByText` rejects after teardown. The rest of the component
  // suite keeps the tight default.
  it("narrows a long checklist through the server-side search", { timeout: 20_000 }, async () => {
    const manyProjects = Array.from({ length: 9 }, (_, index) => ({
      id: `project-${index + 1}`,
      name: index === 0 ? "Needle App" : `Haystack ${index + 1}`,
    }));
    const [needleProject] = manyProjects;
    const user = userEvent.setup();
    // Typing queries the server, so the narrowed list lives under its own
    // search-scoped cache key — seed default and searched pages separately.
    renderWithQuery(
      <BindingRowActions
        orgId="org-1"
        resourceType="ascApiKey"
        resourceId="key-1"
        resourceLabel="the ASC API key"
        boundProjectIds={[]}
        boundToAllProjects={false}
      />,
      {
        seedCache: [
          [
            projectsQueryOptions("org-1", { limit: DROPDOWN_FETCH_LIMIT, status: "all" }).queryKey,
            { items: manyProjects },
          ],
          [
            projectsQueryOptions("org-1", {
              limit: DROPDOWN_FETCH_LIMIT,
              query: "needle",
              status: "all",
            }).queryKey,
            { items: [needleProject] },
          ],
          [
            projectsQueryOptions("org-1", {
              limit: DROPDOWN_FETCH_LIMIT,
              query: "no such project",
              status: "all",
            }).queryKey,
            { items: [] },
          ],
        ],
      },
    );

    await openBindingsDialog(user);
    await expect(screen.findAllByRole("checkbox")).resolves.toHaveLength(9);

    await user.type(screen.getByPlaceholderText("Filter projects…"), "needle");

    // The query waits for typing to pause, so the list narrows async.
    await waitFor(() => {
      expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    });
    expect(screen.getByRole("checkbox", { name: "Needle App" })).toBeInTheDocument();

    await user.clear(screen.getByPlaceholderText("Filter projects…"));
    await user.type(screen.getByPlaceholderText("Filter projects…"), "no such project");

    await expect(
      screen.findByText("No projects match “no such project”."),
    ).resolves.toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("disables the per-project checklist while the org-wide binding is on", async () => {
    const user = userEvent.setup();
    renderWithQuery(
      <BindingRowActions
        orgId="org-1"
        resourceType="androidUploadKeystore"
        resourceId="ks-1"
        resourceLabel="the upload keystore"
        boundProjectIds={PROJECTS.map((project) => project.id)}
        boundToAllProjects
      />,
      { seedCache: seedProjects() },
    );

    await openBindingsDialog(user);

    await expect(screen.findByRole("switch")).resolves.toHaveAttribute("aria-checked", "true");
    for (const checkbox of screen.getAllByRole("checkbox")) {
      expect(checkbox).toHaveAttribute("aria-disabled", "true");
    }
  });
});
