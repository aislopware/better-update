import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { makeOrg, makeSession } from "../../../../tests/helpers/fixtures";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { orgsQueryOptions } from "../../../queries/auth";
import { LeaveOrganizationDialog } from "./-leave-organization-dialog";

import type { OrgResponse } from "../../../../tests/helpers/fixtures";

// The auth client keeps the `fetch` it finds when its module loads, so the stub
// has to be in place before the imports above run.
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", mock);
  return mock;
});

const respond = (orgs: readonly OrgResponse[], removal: () => Response) => {
  // The API client reads it per request, when the stub above is already undone.
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, "http://localhost");
    if (pathname === "/api/members/member-1") {
      return removal();
    }
    return Response.json(pathname.endsWith("/organization/list") ? orgs : makeSession());
  });
};

const confirmLeaving = async () => {
  const onClose = vi.fn<() => void>();
  const { queryClient } = renderWithQuery(
    <LeaveOrganizationDialog organizationName="Acme" memberId="member-1" onClose={onClose} />,
  );
  // As the route guards leave it: loaded once, and never stale by time.
  await queryClient.query(orgsQueryOptions);
  await userEvent.setup().click(screen.getByRole("button", { name: "Leave organization" }));
  return { onClose, queryClient };
};

describe(LeaveOrganizationDialog, () => {
  it("warns about the vault, then removes the membership and reloads the organizations", async () => {
    const orgs = [makeOrg()];
    respond(orgs, () => {
      orgs.pop();
      return Response.json({ deleted: 1 });
    });
    const { onClose, queryClient } = await confirmLeaving();

    expect(screen.getByText(/until an admin rotates the vault/u)).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(queryClient.getQueryData(orgsQueryOptions.queryKey)).toStrictEqual([]);
  });

  it("stays open when the server refuses", async () => {
    respond([makeOrg()], () =>
      Response.json({ _tag: "Conflict", message: "Cannot remove the last owner" }, { status: 409 }),
    );
    const { onClose } = await confirmLeaving();

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ pathname: "/api/members/member-1" }),
        expect.objectContaining({ method: "DELETE" }),
      );
      expect(screen.getByRole("button", { name: "Leave organization" })).toBeEnabled();
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
