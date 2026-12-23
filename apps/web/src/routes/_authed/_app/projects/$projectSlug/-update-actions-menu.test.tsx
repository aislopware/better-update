import { channelsQueryKey } from "@better-update/api-client/react";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Update } from "@better-update/api";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { RowDialogHost } from "../../../../../lib/data-table";
import { DROPDOWN_FETCH_LIMIT } from "../../../../../queries/constants";
import { UpdateActionsMenu } from "./-update-actions-menu";

const update = {
  id: "update-1",
  branchId: "branch-main",
  runtimeVersion: "1.0.0",
  platform: "ios",
  message: "Fix login\n\nThe session cookie was dropped.",
  metadataJson: "{}",
  extraJson: null,
  groupId: "11111111-2222-4333-8444-555555555555",
  rolloutPercentage: 100,
  isRollback: false,
  signature: null,
  certificateChain: null,
  manifestBody: null,
  directiveBody: null,
  fingerprintHash: null,
  gitCommit: null,
  gitDirty: false,
  isEmbedded: false,
  totalAssetSize: 0,
  createdAt: "2026-01-02T00:00:00.000Z",
} satisfies Update;

const openMenu = async (
  user: ReturnType<typeof userEvent.setup>,
  value: Update,
  branchName: string | undefined = "main",
) => {
  renderWithQuery(
    <RowDialogHost>
      <UpdateActionsMenu
        update={value}
        branchName={branchName}
        slug="demo"
        orgId="org-1"
        projectId="proj-1"
      />
    </RowDialogHost>,
    {
      seedCache: [
        [
          [...channelsQueryKey("org-1", "proj-1"), { limit: DROPDOWN_FETCH_LIMIT }],
          { items: [], total: 0, page: 1, limit: DROPDOWN_FETCH_LIMIT },
        ],
      ],
    },
  );
  await user.click(screen.getByRole("button", { name: /^Actions for/u }));
  return screen.findByRole("menu");
};

describe(UpdateActionsMenu, () => {
  it("says once why nothing can follow a signed update", async () => {
    const user = userEvent.setup();
    const menu = await openMenu(user, { ...update, signature: "sig" });

    expect(
      within(menu).getByRole("group", {
        name: "Cannot create a follow-up update from a signed update",
      }),
    ).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Promote to channel" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("gives the reason inside the one item it applies to", async () => {
    const user = userEvent.setup();
    const menu = await openMenu(user, update);

    expect(within(menu).getByRole("menuitem", { name: /^Promote to channel/u })).toHaveTextContent(
      "No other channels available to promote this update to",
    );
    expect(within(menu).getByRole("menuitem", { name: "Republish on branch" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("deletes a group whose message has several lines", async () => {
    const user = userEvent.setup();
    const deleted = vi.fn<() => void>();
    mockFetch({
      [`DELETE /api/updates/${update.groupId}`]: () => {
        deleted();
        return Response.json({ deleted: 1 });
      },
    });
    const menu = await openMenu(user, update);
    await user.click(within(menu).getByRole("menuitem", { name: "Delete update group" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent('All platform variants of "Fix login"');
    await user.type(within(dialog).getByPlaceholderText("11111111"), "11111111");
    await user.click(within(dialog).getByRole("button", { name: "Delete permanently" }));

    await waitFor(() => {
      expect(deleted).toHaveBeenCalledTimes(1);
    });
  });
});
