import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Update } from "@better-update/api";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderRoute } from "../../../../../../tests/helpers/render-route";
import { Route as UpdatesRoute } from "./updates/index";

const update = {
  id: "update-1",
  branchId: "branch-1",
  branchName: "main",
  runtimeVersion: "1.0.0",
  platform: "ios",
  message: "Older publish",
  metadataJson: "{}",
  extraJson: null,
  groupId: "group-1",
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

describe("updates page", () => {
  it("keeps an open dialog when a new publish pushes its update to the next page", async () => {
    let items = [update];
    const empty = () => Response.json({ items: [], total: 0, page: 1, limit: 100 });
    mockFetch({
      "/api/updates": () => Response.json({ items, total: 21, page: 1, limit: 20 }),
      "/api/branches": empty,
      "/api/channels": empty,
    });
    const user = userEvent.setup();
    const { queryClient } = renderRoute(UpdatesRoute, {
      path: "/projects/$projectSlug/updates",
      url: "/projects/demo/updates",
      context: { project: { id: "proj-1", slug: "demo" } },
    });
    await user.click(
      await screen.findByRole("button", { name: "Actions for Older publish (iOS)" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Republish on branch" }));
    await user.type(await screen.findByLabelText(/^Message/u), "Hand-written note");

    items = [{ ...update, id: "update-2", groupId: "group-2", message: "Newer publish" }];
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => {
      expect(screen.getByText("Newer publish")).toBeInTheDocument();
    });

    expect(screen.getByLabelText(/^Message/u)).toHaveValue("Hand-written note");
    expect(screen.getByRole("dialog")).toHaveTextContent("Older publish");
  });
});
