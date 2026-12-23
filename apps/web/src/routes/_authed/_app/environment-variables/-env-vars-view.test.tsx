import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { mockFetch } from "../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../tests/helpers/render-with-query";
import { EnvVarsView } from "./-env-vars-view";

import type { EnvVarsSearch } from "./-env-vars-view";

// The URL, as both route files keep it: patches merged into what it holds.
const Harness = ({
  initial,
  onSearch,
}: {
  initial: EnvVarsSearch;
  onSearch: (search: EnvVarsSearch) => void;
}) => {
  const [search, setSearch] = useState(initial);
  onSearch(search);
  return (
    <EnvVarsView
      mode={{ kind: "project", orgId: "org-1", projectId: "proj-1" }}
      search={search}
      onChangeSearch={(patch) => {
        setSearch((prev) => ({ ...prev, ...patch }));
      }}
    />
  );
};

const renderView = (initial: EnvVarsSearch, routes: Parameters<typeof mockFetch>[0] = {}) => {
  mockFetch(routes);
  const latest: { search: EnvVarsSearch; commits: number } = { search: initial, commits: 0 };
  renderWithQuery(
    <Harness
      initial={initial}
      onSearch={(search) => {
        if (search !== latest.search) {
          latest.commits += 1;
        }
        latest.search = search;
      }}
    />,
  );
  return latest;
};

describe(EnvVarsView, () => {
  it("keeps the filters cleared after Reset, once the search box commits", async () => {
    const user = userEvent.setup();
    const latest = renderView({ query: "", scope: ["project"], environments: ["production"] });

    await user.click(screen.getByRole("button", { name: "Reset" }));
    // The reset itself, then the empty query the search box commits after it.
    await waitFor(() => {
      expect(latest.commits).toBe(2);
    });

    expect(latest.search).toStrictEqual({ query: "", scope: [], environments: [] });
  });

  it("says that the filters match nothing, and clears them", async () => {
    const user = userEvent.setup();
    const latest = renderView(
      { query: "MISTYPED", scope: [], environments: [] },
      { "/api/env-vars": () => Response.json({ items: [] }) },
    );

    await expect(
      screen.findByText("No environment variables match your filters."),
    ).resolves.toBeInTheDocument();
    expect(screen.queryByText("No environment variables")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));

    expect(latest.search.query).toBe("");
    await expect(screen.findByText("No environment variables")).resolves.toBeInTheDocument();
  });

  it("keeps a filter picked while a typed query is still pending", async () => {
    const user = userEvent.setup();
    const latest = renderView({ query: "", scope: [], environments: ["production"] });

    await user.type(screen.getByPlaceholderText("Search by key"), "A");
    await user.click(screen.getByRole("button", { name: /Environment/ }));
    await user.click(await screen.findByRole("option", { name: /Preview/i }));
    await waitFor(() => {
      expect(latest.search.query).toBe("A");
    });

    expect(latest.search.environments).toStrictEqual(["production", "preview"]);
  });
});
