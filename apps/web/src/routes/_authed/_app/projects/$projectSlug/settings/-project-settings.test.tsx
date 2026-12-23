import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Route as ProjectRoute } from "../../$projectSlug";
import { mockFetch } from "../../../../../../../tests/helpers/mock-fetch";
import { Route as SettingsRoute } from "./index";

const project = {
  id: "proj-1",
  organizationId: "org-1",
  name: "Demo",
  slug: "demo",
  createdAt: "2026-01-01T00:00:00.000Z",
  lastActivityAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  logoUrl: null,
  branchCount: 0,
  channelCount: 0,
  updateCount: 0,
};

const renderSettings = async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute();
  const projectRoute = ProjectRoute.update({
    id: "/projects/$projectSlug",
    path: "/projects/$projectSlug",
    getParentRoute: () => rootRoute,
  } as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/projects",
        component: () => <h1>All projects</h1>,
      }),
      projectRoute.addChildren([
        SettingsRoute.update({
          id: "/settings/",
          path: "/settings",
          getParentRoute: () => projectRoute,
        } as never),
      ] as never) as never,
    ]),
    context: { queryClient, activeOrg: { id: "org-1" } },
    history: createMemoryHistory({ initialEntries: ["/projects/demo/settings"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await screen.findByLabelText("Project name");

  const contextProject = () =>
    router.state.matches
      .map((match) => (match.context as { project?: typeof project }).project)
      .find((value) => value !== undefined);
  return { router, contextProject };
};

describe("project settings", () => {
  it("puts a new name in the route context without rebuilding the page", async () => {
    const user = userEvent.setup();
    let current = project;
    const read = () => Response.json(current);
    mockFetch({
      "GET /api/projects/by-slug/demo": read,
      "GET /api/projects/proj-1": read,
      "PATCH /api/projects/proj-1": () => {
        current = { ...project, name: "Renamed" };
        return Response.json(current);
      },
    });
    const { contextProject } = await renderSettings();
    expect(contextProject()?.name).toBe("Demo");
    const field = screen.getByLabelText("Project name");

    await user.clear(field);
    await user.type(field, "Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(contextProject()?.name).toBe("Renamed");
    });
    expect(field).toBeInTheDocument();
  });

  it("sends the new name without the spaces around it, and refuses only spaces", async () => {
    const user = userEvent.setup();
    const renamed = vi.fn<(body: unknown) => void>();
    mockFetch({
      "GET /api/projects/by-slug/demo": () => Response.json(project),
      "GET /api/projects/proj-1": () => Response.json(project),
      "PATCH /api/projects/proj-1": async (request) => {
        renamed(await request.json());
        return Response.json(project);
      },
    });
    await renderSettings();
    const field = screen.getByLabelText("Project name");
    const save = screen.getByRole("button", { name: "Save changes" });

    await user.clear(field);
    await user.type(field, "  ");
    await user.click(save);
    expect(screen.getByText("Name must be at least 2 characters")).toBeInTheDocument();
    expect(renamed).not.toHaveBeenCalled();

    await user.type(field, "My app ");
    await user.tab();
    await user.click(save);
    await waitFor(() => {
      expect(renamed).toHaveBeenCalledWith({ name: "My app" });
    });
  });

  it("opens a project created under a deleted one's slug with its own id", async () => {
    const user = userEvent.setup();
    let current = project;
    const deletedReads = vi.fn<() => void>();
    mockFetch({
      "GET /api/projects/by-slug/demo": () => Response.json(current),
      "GET /api/projects/proj-1": () => {
        if (current.id !== project.id) {
          deletedReads();
        }
        return Response.json(project);
      },
      "GET /api/projects/proj-2": () => Response.json(current),
      "DELETE /api/projects/proj-1": () => {
        current = { ...project, id: "proj-2" };
        return Response.json({ deleted: 1 });
      },
    });
    const { router, contextProject } = await renderSettings();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("alertdialog");
    await user.type(within(dialog).getByPlaceholderText("Demo"), "Demo");
    await user.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
    await screen.findByRole("heading", { name: "All projects" });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    router.history.push("/projects/demo/settings");
    await screen.findByLabelText("Project name");

    expect(contextProject()?.id).toBe("proj-2");
    expect(deletedReads).not.toHaveBeenCalled();
  });

  describe("delete dialog", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const robot = {
      id: "robot-1",
      organizationId: "org-1",
      name: "ci",
      bearerStart: "bu_robot_abc",
      userEncryptionKeyId: "key-robot",
      projectId: "proj-1",
      role: "developer",
      createdAt: at,
    };
    const vault = {
      organizationId: "org-1",
      vaultVersion: 1,
      createdAt: at,
      updatedAt: at,
      rotationPending: false,
      rotationPendingSince: null,
      rotationPendingReason: null,
      envVaultVersion: 1,
      envRotationPending: false,
      envRotationPendingSince: null,
      envRotationPendingReason: null,
      envVaultCutoverAt: at,
    };
    const wrapsOf = (keyId: string) => () =>
      Response.json({
        vaultVersion: 1,
        recipients: [{ userEncryptionKeyId: keyId, createdAt: at }],
      });
    const envWrapsOf = (keyId: string) => () =>
      Response.json({
        envVaultVersion: 1,
        recipients: [{ recipientKind: "machine", recipientId: keyId, createdAt: at }],
      });
    const forbidden = () =>
      Response.json({ _tag: "Forbidden", message: "Not allowed" }, { status: 403 });

    const HELD = /A CI robot of this project can open .* credential downloads stop/u;
    const POSSIBLE = /If a CI robot of this project can open .* credential downloads stop/u;

    const openDialog = async (args: {
      readonly robots: readonly (typeof robot)[];
      readonly wraps: () => Response;
      readonly envWraps: () => Response;
    }) => {
      mockFetch({
        "GET /api/projects/by-slug/demo": () => Response.json(project),
        "GET /api/projects/proj-1": () => Response.json(project),
        "GET /api/robot-accounts": () => Response.json({ items: args.robots }),
        "GET /api/vault": () => Response.json(vault),
        "GET /api/vault/wraps": args.wraps,
        "GET /api/env-vault/wraps": args.envWraps,
      });
      await renderSettings();
      await userEvent.setup().click(screen.getByRole("button", { name: "Delete" }));
      return screen.getByRole("alertdialog");
    };

    it.each([
      ["the credentials vault", wrapsOf("key-robot"), envWrapsOf("key-other")],
      ["the env vault", wrapsOf("key-other"), envWrapsOf("key-robot")],
    ])("warns that downloads stop when a robot can open %s", async (_vault, wraps, envWraps) => {
      const dialog = await openDialog({ robots: [robot], wraps, envWraps });
      await expect(within(dialog).findByText(HELD)).resolves.toBeInTheDocument();
    });

    it("warns when the project has a robot and the recipients cannot be read", async () => {
      const dialog = await openDialog({ robots: [robot], wraps: forbidden, envWraps: forbidden });
      await expect(within(dialog).findByText(POSSIBLE)).resolves.toBeInTheDocument();
    });

    it.each([
      ["no robot", []],
      ["a robot without vault access", [robot]],
    ])("does not mention the vault for %s", async (_case, robots) => {
      const dialog = await openDialog({
        robots,
        wraps: wrapsOf("key-other"),
        envWraps: envWrapsOf("key-other"),
      });
      await waitFor(() => {
        expect(within(dialog).queryByText(/vault/u)).not.toBeInTheDocument();
      });
      expect(within(dialog).getByText(/cannot be undone/u)).toBeInTheDocument();
    });
  });
});
