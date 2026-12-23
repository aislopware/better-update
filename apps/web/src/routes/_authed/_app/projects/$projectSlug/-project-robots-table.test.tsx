import { setTimeout as sleep } from "node:timers/promises";

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { RobotAccountItem } from "@better-update/api-client/react";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { ProjectRobotsTable, ProjectRobotsTableView } from "./-project-robots-table";

import type { EditTarget } from "./-project-robots-mutations";

const makeRobot = (overrides?: Partial<RobotAccountItem>): RobotAccountItem => ({
  id: "robot-1",
  organizationId: "org-1",
  name: "ci-bot",
  bearerStart: "bu_rob_abc",
  userEncryptionKeyId: null,
  projectId: "project-1",
  role: "developer",
  createdAt: "2026-01-01T00:00:00Z",
  ...overrides,
});

describe(ProjectRobotsTableView, () => {
  const onEdit = vi.fn<(target: EditTarget) => void>();

  it("renders the robot with its role in words and its copyable id", () => {
    renderWithQuery(<ProjectRobotsTableView items={[makeRobot()]} onEdit={onEdit} />);

    expect(screen.getByText("ci-bot")).toBeInTheDocument();
    expect(screen.getByText("Developer")).toBeInTheDocument();
    // The id is shown whole — it is what the CLI robot commands take.
    expect(screen.getByText("robot-1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /copy robot id/i })).toBeInTheDocument();
  });

  it("the edit menu item hands the robot's current name + role to onEdit", async () => {
    const user = userEvent.setup();
    renderWithQuery(<ProjectRobotsTableView items={[makeRobot()]} onEdit={onEdit} />);

    await user.click(screen.getByLabelText("Actions for ci-bot"));
    await user.click(await screen.findByRole("menuitem", { name: /edit/i }));

    expect(onEdit).toHaveBeenCalledWith({ id: "robot-1", name: "ci-bot", role: "developer" });
  });
});

describe(ProjectRobotsTable, () => {
  it("keeps the edit of one robot when the rename of another is answered late", async () => {
    const held = Promise.withResolvers<Response>();
    mockFetch({ "PATCH /api/robot-accounts/robot-1": async () => held.promise });
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(
      <ProjectRobotsTable
        projectId="project-1"
        items={[makeRobot(), makeRobot({ id: "robot-2", name: "nightly-bot" })]}
      />,
    );
    const openEdit = async (name: string) => {
      await user.click(screen.getByLabelText(`Actions for ${name}`));
      await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
      return screen.findByLabelText("Name");
    };

    await user.type(await openEdit("ci-bot"), "-2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await user.type(await openEdit("nightly-bot"), "-2");
    held.resolve(Response.json(makeRobot({ name: "ci-bot-2" })));
    await waitFor(() => {
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success");
    });
    // A dialog told to close leaves the page a moment later.
    await sleep(50);

    expect(screen.getByLabelText("Name")).toHaveValue("nightly-bot-2");
  });
});
