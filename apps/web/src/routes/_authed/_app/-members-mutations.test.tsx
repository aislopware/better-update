import {
  memberProjectMembershipsQueryKey,
  projectMembersQueryKey,
} from "@better-update/api-client/react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { membersQueryOptions } from "../../../queries/org";
import { useMembersHandlers } from "./-members-mutations";

const Harness = () => {
  const { removeMemberId, setRemoveMemberId, handleRemove } = useMembersHandlers("org-1");
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setRemoveMemberId("member-1");
        }}
      >
        Pick
      </button>
      <button
        type="button"
        onClick={() => {
          setRemoveMemberId("member-2");
        }}
      >
        Pick another
      </button>
      <output>{removeMemberId}</output>
      <button type="button" onClick={handleRemove}>
        Remove
      </button>
    </>
  );
};

describe(useMembersHandlers, () => {
  it("drops a removed member from the project lists too", async () => {
    mockFetch({ "DELETE /api/members/member-1": () => Response.json({ deleted: 1 }) });
    const stale = [
      membersQueryOptions("org-1").queryKey,
      memberProjectMembershipsQueryKey("org-1"),
      projectMembersQueryKey("proj-1"),
    ];
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(<Harness />, {
      seedCache: stale.map((queryKey) => [queryKey, []]),
    });

    await user.click(screen.getByRole("button", { name: "Pick" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(
        stale.map((queryKey) => queryClient.getQueryState(queryKey)?.isInvalidated),
      ).toStrictEqual([true, true, true]);
    });
  });

  it("keeps asking about another member when the first removal is answered late", async () => {
    const held = Promise.withResolvers<Response>();
    mockFetch({ "DELETE /api/members/member-1": async () => held.promise });
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(<Harness />);

    await user.click(screen.getByRole("button", { name: "Pick" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Pick another" }));
    held.resolve(Response.json({ deleted: 1 }));
    await waitFor(() => {
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success");
    });

    expect(screen.getByRole("status")).toHaveTextContent("member-2");
  });
});
