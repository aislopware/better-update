import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { BranchItem } from "@better-update/api-client/react";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { CreateBranchDialog } from "./-create-branch-dialog";
import { RenameBranchDialog } from "./-rename-branch-dialog";

const branch = {
  id: "branch-1",
  projectId: "proj-1",
  name: "main",
  createdAt: "2026-01-01T00:00:00.000Z",
  isBuiltin: false,
  updateCount: 0,
  channelNames: [],
  latestUpdateAt: null,
} satisfies BranchItem;

const mockBranchWrites = () => {
  const saved = vi.fn<(body: unknown) => void>();
  const save = async (request: Request) => {
    saved(await request.json());
    return Response.json(branch);
  };
  mockFetch({ "POST /api/branches": save, "PATCH /api/branches/branch-1": save });
  return saved;
};

const openCreateDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  renderWithQuery(<CreateBranchDialog orgId="org-1" projectId="proj-1" />);
  await user.click(screen.getByRole("button", { name: "Create branch" }));
  return screen.getByRole("dialog");
};

describe(CreateBranchDialog, () => {
  it("shows validation error when name is empty on blur", async () => {
    const user = userEvent.setup();
    const dialog = await openCreateDialog(user);

    await user.click(within(dialog).getByLabelText("Branch name"));
    await user.tab();

    await expect(
      within(dialog).findByText("Name must be at least 2 characters"),
    ).resolves.toBeInTheDocument();
  });

  it("refuses a name of spaces", async () => {
    const user = userEvent.setup();
    const saved = mockBranchWrites();
    const dialog = await openCreateDialog(user);

    await user.type(within(dialog).getByLabelText("Branch name"), "   {Enter}");

    await expect(
      within(dialog).findByText("Name must be at least 2 characters"),
    ).resolves.toBeInTheDocument();
    expect(saved).not.toHaveBeenCalled();
  });

  it("creates the branch without the spaces around its name", async () => {
    const user = userEvent.setup();
    const saved = mockBranchWrites();
    const dialog = await openCreateDialog(user);

    await user.type(within(dialog).getByLabelText("Branch name"), " production ");
    await user.click(within(dialog).getByRole("button", { name: "Create branch" }));

    await waitFor(() => {
      expect(saved).toHaveBeenCalledWith({ projectId: "proj-1", name: "production" });
    });
  });
});

describe(RenameBranchDialog, () => {
  it("starts from the current name and refreshes everything that shows it", async () => {
    const user = userEvent.setup();
    const saved = mockBranchWrites();
    const { queryClient } = renderWithQuery(
      <RenameBranchDialog branch={branch} orgId="org-1" projectId="proj-1" />,
    );
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    await user.click(screen.getByRole("button", { name: "Rename branch" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Branch name")).toHaveValue("main");

    await user.type(within(dialog).getByLabelText("Branch name"), "-2");
    await user.click(within(dialog).getByRole("button", { name: "Rename" }));

    await waitFor(() => {
      expect(saved).toHaveBeenCalledWith({ name: "main-2" });
    });
    const refreshed = invalidateSpy.mock.calls.map(([filters]) => filters?.queryKey?.[4]);
    expect(refreshed).toStrictEqual([
      "branches",
      "channels",
      "updates",
      "update",
      "update-group",
      "build-compatibility-matrix",
    ]);
  });
});
