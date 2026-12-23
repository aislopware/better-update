import { Toolbar } from "@better-update/ui/components/toolbar";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DataTableFacetedFilter } from "./data-table-faceted-filter";

describe(DataTableFacetedFilter, () => {
  it("reports options that failed to load, also beside a value already selected", async () => {
    const onRetry = vi.fn<() => void>();
    const user = userEvent.setup();
    render(
      <Toolbar>
        <DataTableFacetedFilter
          title="Branch"
          options={[{ label: "main", value: "branch-main" }]}
          selected={["branch-main"]}
          onChange={() => {}}
          search=""
          onSearchChange={() => {}}
          isError
          onRetry={onRetry}
        />
      </Toolbar>,
    );

    await user.click(screen.getByRole("button", { name: /Branch/u }));
    expect(screen.getByRole("dialog", { name: "Branch" })).toBeInTheDocument();
    await expect(screen.findByRole("alert")).resolves.toHaveTextContent("Could not load results.");
    expect(screen.queryByText("No results found.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByPlaceholderText("Branch")).toHaveFocus();
  });
});
