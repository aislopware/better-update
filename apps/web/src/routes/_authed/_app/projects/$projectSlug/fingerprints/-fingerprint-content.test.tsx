import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../../tests/helpers/render-with-query";
import { fireAndForget } from "../../../../../../lib/data-table";
import { FingerprintContent } from "./-fingerprint-content";

const HASH = "fingerprint-1";
const TOTAL_UPDATES = 21;

const update = (index: number) => ({
  id: `update-${index}`,
  branchId: "branch-production",
  runtimeVersion: "1.0.0",
  platform: "ios",
  message: `Release ${index}`,
  metadataJson: "{}",
  extraJson: null,
  groupId: `group-${index}`,
  rolloutPercentage: 100,
  isRollback: false,
  signature: null,
  certificateChain: null,
  manifestBody: null,
  directiveBody: null,
  fingerprintHash: HASH,
  gitCommit: null,
  gitDirty: false,
  isEmbedded: false,
  totalAssetSize: 0,
  createdAt: "2026-01-02T00:00:00.000Z",
});

const updates = (count: number) => Array.from({ length: count }, (_, index) => update(index + 1));

const openNextPage = async () => {
  await userEvent.click(
    within(screen.getByRole("navigation")).getByRole("button", { name: /next/iu }),
  );
};

const renderPage = (initial: readonly ReturnType<typeof update>[]) => {
  let current = initial;
  const requests: URL[] = [];
  const paged = (list: () => readonly unknown[]) => (request: Request) => {
    const items = list();
    const url = new URL(request.url);
    requests.push(url);
    const page = Number(url.searchParams.get("page"));
    const limit = Number(url.searchParams.get("limit"));
    return Response.json({
      items: items.slice((page - 1) * limit, page * limit),
      total: items.length,
      page,
      limit,
    });
  };
  mockFetch({ "/api/builds": paged(() => []), "/api/updates": paged(() => current) });
  const { queryClient } = renderWithQuery(
    <FingerprintContent orgId="org-1" projectId="proj-1" projectSlug="demo" hash={HASH} />,
  );
  /** What a refetch finds once updates were deleted somewhere else. */
  const shrinkTo = (next: readonly ReturnType<typeof update>[]) => {
    current = next;
    act(() => {
      fireAndForget(queryClient.invalidateQueries());
    });
  };
  return { requests, shrinkTo };
};

describe(FingerprintContent, () => {
  it("asks the server for one page of this fingerprint at a time", async () => {
    const { requests } = renderPage(updates(TOTAL_UPDATES));

    await expect(screen.findByText("Release 1")).resolves.toBeInTheDocument();
    expect(screen.getByText("No builds carry this fingerprint.")).toBeInTheDocument();
    expect(screen.queryByText("Release 21")).not.toBeInTheDocument();
    expect(requests.map((url) => url.searchParams.get("fingerprintHash"))).toStrictEqual([
      HASH,
      HASH,
    ]);

    await openNextPage();

    await expect(screen.findByText("Release 21")).resolves.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("Release 1")).not.toBeInTheDocument();
    });
  });

  it("goes back to the last page there is when the list gets shorter", async () => {
    const { shrinkTo } = renderPage(updates(TOTAL_UPDATES));
    await screen.findByText("Release 1");
    await openNextPage();
    await screen.findByText("Release 21");

    shrinkTo(updates(TOTAL_UPDATES - 1));

    await expect(screen.findByText("Release 20")).resolves.toBeInTheDocument();
    expect(screen.queryByText("Release 21")).not.toBeInTheDocument();
  });

  it("says once that nothing carries the fingerprint", async () => {
    renderPage([]);

    await expect(screen.findByText("No builds or updates yet")).resolves.toBeInTheDocument();
    expect(screen.queryByText("Updates")).not.toBeInTheDocument();
  });
});
