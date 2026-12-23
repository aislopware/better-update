import { updateAnalyticsQueryOptions } from "@better-update/api-client/react";
import { screen } from "@testing-library/react";

import { renderWithQuery } from "../../../../../../../tests/helpers/render-with-query";
import { PlatformVariantDownloads } from "./-platform-variant-downloads";

const renderDownloads = (answer: { totalRequests: number; unavailable: boolean }) =>
  renderWithQuery(<PlatformVariantDownloads orgId="org-1" projectId="proj-1" updateId="upd-1" />, {
    seedCache: [
      [
        updateAnalyticsQueryOptions("org-1", "proj-1", "upd-1", "30d").queryKey,
        {
          updateId: "upd-1",
          uniqueDevices: 0,
          byResponseType: { manifest: 0, directive: 0, no_update: 0 },
          timeSeries: [],
          ...answer,
        },
      ],
    ],
  });

describe(PlatformVariantDownloads, () => {
  it("shows the count the server read", async () => {
    renderDownloads({ totalRequests: 0, unavailable: false });

    await expect(screen.findByText("0")).resolves.toBeInTheDocument();
  });

  it("does not show an outage as zero downloads", async () => {
    renderDownloads({ totalRequests: 0, unavailable: true });

    await expect(screen.findByText("Unavailable")).resolves.toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });
});
