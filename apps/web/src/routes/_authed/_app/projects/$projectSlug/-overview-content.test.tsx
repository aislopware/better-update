import { screen } from "@testing-library/react";

import type { Channel } from "@better-update/api";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { OverviewContent } from "./-overview-content";

// Draws a canvas, which jsdom has none of, from data of its own.
vi.mock(import("../../../../../components/shipping-activity"), () => ({
  ShippingActivityPanel: () => <div />,
}));

const channel = (name: string, isBuiltin: boolean) =>
  ({
    id: `channel-${name}`,
    projectId: "proj-1",
    name,
    branchId: `branch-${name}`,
    branchName: name,
    branchMappingJson: null,
    cacheVersion: 0,
    isPaused: false,
    isBuiltin,
    createdAt: "2026-01-01T00:00:00.000Z",
  }) satisfies Channel;

const update = {
  id: "update-1",
  branchId: "branch-production",
  runtimeVersion: "1.0.0",
  platform: "ios",
  message: "Release update",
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
};

const page = (items: readonly unknown[]) =>
  Response.json({ items, total: items.length, page: 1, limit: 100 });

const channelLinks = () =>
  screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("href")?.startsWith("/projects/demo/channels/"));

const renderOverview = (channels: readonly Channel[]) => {
  const updateRequests = vi.fn<(url: string) => void>();
  mockFetch({
    "/api/channels": () => page(channels),
    "/api/updates": (request) => {
      updateRequests(request.url);
      return page([update]);
    },
    "/api/builds": () => page([]),
    "/api/runtimes": () => page([]),
  });
  renderWithQuery(
    <OverviewContent scope={{ orgId: "org-1", projectId: "proj-1", projectSlug: "demo" }} />,
  );
  return updateRequests;
};

describe(OverviewContent, () => {
  it("lists a few channels, built-in ones first, and links to the rest", async () => {
    const previews = Array.from({ length: 20 }, (_, index) => channel(`feature-${index}`, false));
    const updateRequests = renderOverview([...previews, channel("production", true)]);

    await expect(
      screen.findByRole("link", { name: "View all 21 channels →" }),
    ).resolves.toHaveAttribute("href", "/projects/demo/channels");
    expect(channelLinks()).toHaveLength(8);
    expect(channelLinks()[0]).toHaveTextContent("production");
    // One per listed channel, and one for the recent updates.
    expect(updateRequests).toHaveBeenCalledTimes(9);
  });

  it("does not count channels when every one is listed", async () => {
    renderOverview([channel("production", true)]);

    await expect(
      screen.findByRole("link", { name: "View channels →" }),
    ).resolves.toBeInTheDocument();
    expect(channelLinks()).toHaveLength(1);
  });
});
