import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import type { SortingState } from "@tanstack/react-table";

import { PAGE_SIZE } from "./compute-pagination";
import { DataTableView } from "./data-table-view";
import { useClientPagedTable } from "./use-client-paged-table";

import type { DataTableColumnDef } from "./table-features";

interface TestRow {
  readonly id: string;
  readonly name: string;
}

const columns: DataTableColumnDef<TestRow>[] = [
  { id: "name", accessorKey: "name", header: "Name" },
];

const makeRows = (count: number): TestRow[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `row-${index}`,
    name: `Row ${String(index + 1).padStart(2, "0")}`,
  }));

const PagedTable = ({ data }: { data: TestRow[] }) => {
  const [sorting, setSorting] = useState<SortingState>([{ id: "name", desc: false }]);
  const { table, pagination } = useClientPagedTable(
    {
      data,
      getRowId: (row) => row.id,
      columns,
      state: { sorting },
      onSortingChange: setSorting,
      enableSortingRemoval: false,
    },
    "row",
  );
  return <DataTableView table={table} columnsCount={1} pagination={pagination} />;
};

const names = (): (string | null)[] => {
  const [, body] = screen.getAllByRole("rowgroup");
  return within(body!)
    .getAllByRole("row")
    .map((row) => row.textContent);
};

const openPageTwo = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: /next page/i }));
  expect(names()).toStrictEqual(["Row 21", "Row 22"]);
};

describe(useClientPagedTable, () => {
  it("sorts the whole list before it cuts a page", async () => {
    const user = userEvent.setup();
    render(<PagedTable data={makeRows(PAGE_SIZE + 2).toReversed()} />);

    expect(names()).toHaveLength(PAGE_SIZE);
    expect(names()[0]).toBe("Row 01");
    await openPageTwo(user);
  });

  it("stays on the page when the same rows arrive again", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PagedTable data={makeRows(PAGE_SIZE + 2)} />);
    await openPageTwo(user);

    rerender(<PagedTable data={makeRows(PAGE_SIZE + 2)} />);
    // The table's own reset lands after the render that caused it.
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(names()).toStrictEqual(["Row 21", "Row 22"]);
  });

  it("falls back to the last page left when its rows are gone", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PagedTable data={makeRows(PAGE_SIZE + 2)} />);
    await openPageTwo(user);

    rerender(<PagedTable data={makeRows(PAGE_SIZE)} />);

    expect(names()).toHaveLength(PAGE_SIZE);
  });

  it("returns to page 1 on a new sort", async () => {
    const user = userEvent.setup();
    render(<PagedTable data={makeRows(PAGE_SIZE + 2)} />);
    await openPageTwo(user);

    await user.click(screen.getByRole("button", { name: "Name" }));

    expect(names()).toHaveLength(PAGE_SIZE);
    expect(names()[0]).toBe("Row 22");
  });
});
