import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ReactElement } from "react";

import { mockFetch } from "../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../tests/helpers/render-with-query";
import { ThemeContext } from "../lib/theme-context-value";
import { ShippingActivityPanel, ShippingActivityRail } from "./shipping-activity";

// Draws a canvas, which jsdom has none of.
const { chartModule } = vi.hoisted(() => ({ chartModule: "@better-update/ui/components/chart" }));
vi.mock(chartModule, () => ({
  ChartPalette: { categorical: () => "#000000" },
  TimeseriesChart: () => <div>activity chart</div>,
}));

const THEME = { theme: "light", resolvedTheme: "light", updateTheme: () => {} } as const;

const renderActivity = (ui: ReactElement) =>
  renderWithQuery(<ThemeContext value={THEME}>{ui}</ThemeContext>);

const answer = {
  series: [{ date: "2026-01-01", updates: 7, builds: 3 }],
  totalUpdates: 7,
  totalBuilds: 3,
};

describe.each([
  [
    "panel",
    <ShippingActivityPanel
      key="panel"
      orgId="org-1"
      extras={[{ label: "Channels", value: "4 channels" }]}
    />,
  ],
  ["rail", <ShippingActivityRail key="rail" orgId="org-1" />],
])("shipping activity %s", (_form, ui) => {
  it("reports a failed request instead of drawing it as zero, and tries again", async () => {
    const respond = vi
      .fn<() => Response>()
      .mockReturnValueOnce(new Response("down", { status: 503 }))
      .mockImplementation(() => Response.json(answer));
    mockFetch({ "/api/analytics/activity": respond });
    const user = userEvent.setup();
    renderActivity(ui);

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("Updates published")).not.toBeInTheDocument();
    expect(screen.queryByText("activity chart")).not.toBeInTheDocument();

    await user.click(retry);

    await expect(screen.findByText("activity chart")).resolves.toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
  });
});

describe(ShippingActivityPanel, () => {
  it("keeps the standing counts beneath a failed request", async () => {
    mockFetch({});
    renderActivity(
      <ShippingActivityPanel orgId="org-1" extras={[{ label: "Channels", value: "4 channels" }]} />,
    );

    await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText("4 channels")).toBeInTheDocument();
  });
});
