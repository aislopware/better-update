import {
  adoptionQueryOptions,
  channelAnalyticsQueryOptions,
  channelsQueryOptions,
  deliveryAnalyticsQueryOptions,
  desktopAnalyticsQueryOptions,
  platformAnalyticsQueryOptions,
  updateAnalyticsQueryOptions,
  updateQueryOptions,
  updatesQueryOptions,
} from "@better-update/api-client/react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { DesktopAnalyticsResult } from "@better-update/api";

import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { ThemeContext } from "../../../../../lib/theme-context-value";
import { AnalyticsTab } from "./-analytics-tab";

import type { AnalyticsSearch } from "./-analytics-tab";

// ECharts draws to a canvas jsdom does not have, and these tests are about
// which of the two section shapes renders — not about what the charts draw.
// The module path is hoisted so the partial factory takes vi.mock's loose
// overload, as elsewhere in this suite.
const { chartModule } = vi.hoisted(() => ({
  chartModule: "@better-update/ui/components/chart",
}));

vi.mock(chartModule, async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Chart: () => <div data-testid="chart" />,
  TimeseriesChart: () => <div data-testid="chart" />,
}));

const ORG_ID = "org-analytics";
const PROJECT_ID = "proj-analytics";
const PERIOD = "7d";
const SEARCH = { period: PERIOD, channel: undefined, update: undefined } as const;

const DROPDOWN_LIMIT = { limit: 100 };

const NO_DESKTOP: typeof DesktopAnalyticsResult.Type = {
  checks: 0,
  installs: 0,
  updaters: [],
  clientVersions: [],
  releases: [],
  unavailable: false,
};

const seed = (
  adoption: { readonly updates: readonly unknown[]; readonly unavailable?: boolean },
  platforms: { readonly platforms: readonly unknown[]; readonly unavailable?: boolean },
  desktop: Partial<typeof NO_DESKTOP> = {},
): [readonly unknown[], unknown][] => [
  [
    desktopAnalyticsQueryOptions(ORG_ID, PROJECT_ID, PERIOD).queryKey,
    { ...NO_DESKTOP, ...desktop },
  ],
  [adoptionQueryOptions(ORG_ID, PROJECT_ID, PERIOD).queryKey, { unavailable: false, ...adoption }],
  [
    platformAnalyticsQueryOptions(ORG_ID, PROJECT_ID, PERIOD).queryKey,
    { unavailable: false, ...platforms },
  ],
  // The delivery card reads its own dataset; nothing here asserts on it.
  [
    deliveryAnalyticsQueryOptions(ORG_ID, PROJECT_ID, PERIOD).queryKey,
    {
      downloads: 0,
      patchDownloads: 0,
      fullDownloads: 0,
      notFound: 0,
      bytesServed: 0,
      patchEligibleRequests: 0,
      unavailable: false,
    },
  ],
  // The pickers in the channel and traffic cards suspend on their own lists.
  [channelsQueryOptions(ORG_ID, PROJECT_ID, DROPDOWN_LIMIT).queryKey, { items: [], total: 0 }],
  [updatesQueryOptions(ORG_ID, PROJECT_ID, DROPDOWN_LIMIT).queryKey, { items: [], total: 0 }],
];

// The charts read the resolved theme; nothing here asserts on colour, so a
// fixed light theme stands in for the provider the app mounts.
const THEME = { theme: "light", resolvedTheme: "light", updateTheme: () => {} } as const;

const renderTab = (seedCache: [readonly unknown[], unknown][], search: AnalyticsSearch = SEARCH) =>
  renderWithQuery(
    <ThemeContext value={THEME}>
      <AnalyticsTab
        orgId={ORG_ID}
        projectId={PROJECT_ID}
        search={search}
        onSearchChange={() => {}}
      />
    </ThemeContext>,
    { seedCache },
  );

describe(AnalyticsTab, () => {
  it("says it once for the whole section when no device has reported", async () => {
    renderTab(seed({ updates: [] }, { platforms: [] }));

    await expect(screen.findByText("No analytics in this period")).resolves.toBeInTheDocument();
    expect(screen.queryByText("Update adoption")).not.toBeInTheDocument();
    expect(screen.queryByText("Channel health")).not.toBeInTheDocument();
  });

  // Zeros because the server could not ask read identically to zeros because
  // nobody has run the app — telling them apart is the point of the flag.
  it("distinguishes a telemetry outage from a project with no traffic", async () => {
    renderTab(seed({ updates: [], unavailable: true }, { platforms: [], unavailable: true }));

    await expect(screen.findByText("Analytics unavailable")).resolves.toBeInTheDocument();
    expect(screen.queryByText("No analytics in this period")).not.toBeInTheDocument();
  });

  it("shows the cards when either source has something to plot", async () => {
    renderTab(
      seed({ updates: [] }, { platforms: [{ platform: "ios", devices: 12, requests: 40 }] }),
    );

    await expect(screen.findByText("Platform split")).resolves.toBeInTheDocument();
    expect(screen.getByText("Channel health")).toBeInTheDocument();
    expect(screen.queryByText("No analytics in this period")).not.toBeInTheDocument();
    expect(screen.queryByText("Desktop updates")).not.toBeInTheDocument();
  });

  it("shows only the desktop card for a project whose traffic is all desktop feeds", async () => {
    renderTab(
      seed(
        { updates: [] },
        { platforms: [] },
        {
          checks: 42,
          installs: 7,
          updaters: [{ platform: "windows", updater: "electron", checks: 42 }],
          clientVersions: [{ platform: "windows", version: "1.2.0", checks: 42 }],
          releases: [{ releaseId: "rel-1", downloads: 3, bytes: 3_000_000 }],
        },
      ),
    );

    await expect(screen.findByText("Desktop updates")).resolves.toBeInTheDocument();
    expect(screen.getByText(/42 checks · 7 installs · 3 downloads/u)).toBeInTheDocument();
    expect(screen.queryByText("Update adoption")).not.toBeInTheDocument();
    expect(screen.queryByText("No analytics in this period")).not.toBeInTheDocument();
    expect(screen.queryByText(/unavailable/iu)).not.toBeInTheDocument();
  });

  it("keeps the desktop card when only the OTA queries fail, and says so", async () => {
    renderTab(
      seed(
        { updates: [], unavailable: true },
        { platforms: [], unavailable: true },
        { checks: 42, installs: 7 },
      ),
    );

    await expect(screen.findByText("Desktop updates")).resolves.toBeInTheDocument();
    expect(screen.getByText("OTA update analytics unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Update adoption")).not.toBeInTheDocument();
  });

  it("does not report a desktop outage as no desktop traffic", async () => {
    renderTab(seed({ updates: [] }, { platforms: [] }, { unavailable: true }));

    await expect(screen.findByText("No analytics in this period")).resolves.toBeInTheDocument();
    expect(screen.getByText(/desktop traffic is unknown/u)).toBeInTheDocument();
  });

  describe("the channel and update pickers", () => {
    const traffic = (totalRequests: number) => ({
      totalRequests,
      uniqueDevices: 1,
      byResponseType: { manifest: totalRequests, directive: 0, no_update: 0 },
      responseTypeDistribution: { manifest: totalRequests, directive: 0, no_update: 0 },
      timeSeries: [],
      unavailable: false,
    });

    // The first page holds only the newest of each, whose numbers must not show.
    const seedPickers = (): [readonly unknown[], unknown][] => [
      ...seed({ updates: [] }, { platforms: [{ platform: "ios", devices: 1, requests: 1 }] }),
      [
        channelsQueryOptions(ORG_ID, PROJECT_ID, DROPDOWN_LIMIT).queryKey,
        { items: [{ id: "chan-new", name: "newest" }], total: 101 },
      ],
      [
        updatesQueryOptions(ORG_ID, PROJECT_ID, DROPDOWN_LIMIT).queryKey,
        { items: [{ id: "upd-new", message: "Newest update" }], total: 101 },
      ],
      [
        channelAnalyticsQueryOptions(ORG_ID, PROJECT_ID, "newest", PERIOD).queryKey,
        { channel: "newest", ...traffic(111) },
      ],
      [
        channelAnalyticsQueryOptions(ORG_ID, PROJECT_ID, "feature/old", PERIOD).queryKey,
        { channel: "feature/old", ...traffic(222) },
      ],
      [
        updateAnalyticsQueryOptions(ORG_ID, PROJECT_ID, "upd-new", PERIOD).queryKey,
        { updateId: "upd-new", ...traffic(333) },
      ],
      [
        updateAnalyticsQueryOptions(ORG_ID, PROJECT_ID, "upd-old", PERIOD).queryKey,
        { updateId: "upd-old", ...traffic(444) },
      ],
      [
        updateQueryOptions(ORG_ID, PROJECT_ID, "upd-old").queryKey,
        { id: "upd-old", message: "Old hotfix" },
      ],
    ];

    it("charts the channel and the update the URL names", async () => {
      renderTab(seedPickers(), { period: PERIOD, channel: "feature/old", update: "upd-old" });

      await expect(screen.findByText(/^222 requests/u)).resolves.toBeInTheDocument();
      await expect(screen.findByText(/^444 requests/u)).resolves.toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "Channel" })).toHaveTextContent("feature/old");
      expect(screen.getByRole("combobox", { name: "Update" })).toHaveTextContent("Old hotfix");
    });

    it("charts the first item of each picker when the URL names none", async () => {
      renderTab(seedPickers());

      await expect(screen.findByText(/^111 requests/u)).resolves.toBeInTheDocument();
      await expect(screen.findByText(/^333 requests/u)).resolves.toBeInTheDocument();
    });

    it.each([
      { from: "the default", update: undefined },
      { from: "the URL", update: "upd-new" },
    ])(
      "keeps the name of a first-page update from $from while a search excludes it",
      async ({ update }) => {
        const user = userEvent.setup();
        renderTab(
          [
            ...seedPickers(),
            [
              updatesQueryOptions(ORG_ID, PROJECT_ID, { ...DROPDOWN_LIMIT, query: "hotfix" })
                .queryKey,
              { items: [{ id: "upd-old", message: "Old hotfix" }], total: 1 },
            ],
          ],
          { ...SEARCH, update },
        );

        const trigger = await screen.findByRole("combobox", { name: "Update" });
        await user.click(trigger);
        await user.type(await screen.findByPlaceholderText("Search updates…"), "hotfix");

        await expect(
          screen.findByRole("option", { name: "Old hotfix" }),
        ).resolves.toBeInTheDocument();
        expect(screen.queryByRole("option", { name: "Newest update" })).not.toBeInTheDocument();
        expect(trigger).toHaveTextContent("Newest update");
      },
    );
  });
});
