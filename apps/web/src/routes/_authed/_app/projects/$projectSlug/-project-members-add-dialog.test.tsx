import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { AddProjectMemberDialog } from "./-project-members-add-dialog";

const { authClientModule, listMembers } = vi.hoisted(() => ({
  authClientModule: "../../../../../lib/auth-client",
  listMembers: vi.fn<() => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { organization: { listMembers } },
}));

describe(AddProjectMemberDialog, () => {
  it("says that the members did not load, and loads them on a retry", async () => {
    listMembers.mockResolvedValue({ data: null, error: { status: 429, message: "Slow down" } });
    renderWithQuery(
      <AddProjectMemberDialog orgId="org-1" projectId="proj-1" existingMembers={[]} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add member" }));

    await expect(screen.findByText("Slow down")).resolves.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add to project" })).not.toBeInTheDocument();

    listMembers.mockResolvedValue({
      data: {
        members: [
          { id: "member-1", role: "member", user: { name: "Ada", email: "ada@example.com" } },
        ],
      },
      error: null,
    });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await userEvent.click(await screen.findByRole("combobox", { name: "Member" }));
    await expect(
      screen.findByRole("option", { name: "Ada (ada@example.com)" }),
    ).resolves.toBeInTheDocument();
  });
});
