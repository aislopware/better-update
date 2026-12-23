import {
  memberProjectMembershipsQueryKey,
  projectMembersQueryKey,
} from "@better-update/api-client/react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { useProjectMembersHandlers } from "./-project-members-mutations";

const Harness = () => {
  const { handleRoleChange } = useProjectMembersHandlers("org-1", "proj-1");
  return (
    <button
      type="button"
      onClick={() => {
        handleRoleChange("member-1", "reporter");
      }}
    >
      Make reporter
    </button>
  );
};

describe(useProjectMembersHandlers, () => {
  it("refreshes the organization's membership summary with the project's list", async () => {
    mockFetch({
      "/api/projects/proj-1/members/member-1": () =>
        Response.json({
          id: "project-member-1",
          projectId: "proj-1",
          principalType: "member",
          principalId: "member-1",
          role: "reporter",
          allProjects: false,
          displayName: "Test User",
          email: "test@example.com",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: null,
        }),
    });
    const stale = [memberProjectMembershipsQueryKey("org-1"), projectMembersQueryKey("proj-1")];
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(<Harness />, {
      seedCache: stale.map((queryKey) => [queryKey, []]),
    });

    await user.click(screen.getByRole("button", { name: "Make reporter" }));

    await waitFor(() => {
      expect(
        stale.map((queryKey) => queryClient.getQueryState(queryKey)?.isInvalidated),
      ).toStrictEqual([true, true]);
    });
  });
});
