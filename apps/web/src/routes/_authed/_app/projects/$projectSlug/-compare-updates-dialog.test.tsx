import { updatesQueryOptions } from "@better-update/api-client/react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Update } from "@better-update/api";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { DROPDOWN_FETCH_LIMIT } from "../../../../../queries/constants";
import { CompareUpdatesDialog, diffAssets } from "./-compare-updates-dialog";

describe(diffAssets, () => {
  it("returns empty diff when both sides are identical", () => {
    const assets = [
      { hash: "h1", key: "a.js" },
      { hash: "h2", key: "b.js" },
    ];
    const result = diffAssets(assets, assets);
    expect(result.addedCount).toBe(0);
    expect(result.removedCount).toBe(0);
    expect(result.unchangedCount).toBe(2);
  });

  it("counts added assets (only in right) and removed assets (only in left)", () => {
    const left = [
      { hash: "h1", key: "a.js" },
      { hash: "h2", key: "b.js" },
      { hash: "h3", key: "c.js" },
    ];
    const right = [
      { hash: "h2", key: "b.js" },
      { hash: "h3", key: "c.js" },
      { hash: "h4", key: "d.js" },
      { hash: "h5", key: "e.js" },
    ];
    const result = diffAssets(left, right);
    expect(result.addedCount).toBe(2);
    expect(result.removedCount).toBe(1);
    expect(result.unchangedCount).toBe(2);
    expect(result.added.map((asset) => asset.hash).toSorted()).toStrictEqual(["h4", "h5"]);
    expect(result.removed.map((asset) => asset.hash).toSorted()).toStrictEqual(["h1"]);
  });

  it("treats identical key but different hash as removed + added", () => {
    const left = [{ hash: "old-hash", key: "bundle.js" }];
    const right = [{ hash: "new-hash", key: "bundle.js" }];
    const result = diffAssets(left, right);
    expect(result.addedCount).toBe(1);
    expect(result.removedCount).toBe(1);
    expect(result.unchangedCount).toBe(0);
    expect(result.added[0]?.hash).toBe("new-hash");
    expect(result.removed[0]?.hash).toBe("old-hash");
  });

  it("handles empty left side (everything added)", () => {
    const result = diffAssets([], [{ hash: "h1", key: "a.js" }]);
    expect(result.addedCount).toBe(1);
    expect(result.removedCount).toBe(0);
    expect(result.unchangedCount).toBe(0);
  });

  it("handles empty right side (everything removed)", () => {
    const result = diffAssets([{ hash: "h1", key: "a.js" }], []);
    expect(result.addedCount).toBe(0);
    expect(result.removedCount).toBe(1);
    expect(result.unchangedCount).toBe(0);
  });
});

const makeUpdate = (id: string, message: string): Update => ({
  id,
  branchId: "branch-main",
  branchName: "main",
  runtimeVersion: "1.0.0",
  platform: "ios",
  message,
  metadataJson: "{}",
  extraJson: null,
  groupId: `group-${id}`,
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
  createdAt: "2026-01-02T00:00:00Z",
});

describe(CompareUpdatesDialog, () => {
  const newest = makeUpdate("update-newest", "Newest fix");
  // Beyond the first page: only a search reaches it.
  const oldest = makeUpdate("update-oldest", "First release");

  const renderDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    const page = (items: readonly Update[]) => ({ items, total: 2, page: 1, limit: 100 });
    renderWithQuery(<CompareUpdatesDialog orgId="org-1" projectId="proj-1" />, {
      seedCache: [
        [
          updatesQueryOptions("org-1", "proj-1", { limit: DROPDOWN_FETCH_LIMIT }).queryKey,
          page([newest]),
        ],
        [
          updatesQueryOptions("org-1", "proj-1", { limit: DROPDOWN_FETCH_LIMIT, query: "first" })
            .queryKey,
          page([oldest]),
        ],
      ],
    });
    await user.click(screen.getByRole("button", { name: "Compare" }));
    await user.click(await screen.findByRole("combobox", { name: "Update A" }));
    await user.type(await screen.findByPlaceholderText("Search updates…"), "first");
    await user.click(await screen.findByRole("option", { name: /First release/u }));
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Search updates…")).not.toBeInTheDocument();
    });
    await user.click(screen.getByRole("combobox", { name: "Update B" }));
    await user.click(await screen.findByRole("option", { name: /Newest fix/u }));
  };

  it("keeps both labels readable after a swap", async () => {
    mockFetch({
      "/api/updates/update-oldest/assets": () => Response.json([]),
      "/api/updates/update-newest/assets": () => Response.json([]),
    });
    const user = userEvent.setup();
    await renderDialog(user);

    await user.click(screen.getByRole("button", { name: "Swap A and B" }));

    expect(screen.getByRole("combobox", { name: "Update A" })).toHaveTextContent("Newest fix");
    expect(screen.getByRole("combobox", { name: "Update B" })).toHaveTextContent("First release");
  });

  it("requests both asset lists before either answers", async () => {
    const never = async () => new Promise<Response>(() => {});
    const fetchMock = mockFetch({
      "/api/updates/update-oldest/assets": never,
      "/api/updates/update-newest/assets": never,
    });
    const user = userEvent.setup();
    await renderDialog(user);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
