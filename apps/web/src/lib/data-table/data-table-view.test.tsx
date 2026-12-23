import { setTimeout as sleep } from "node:timers/promises";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { DataTableView } from "./data-table-view";
import { useDataTable } from "./table-features";
import { useRowDialog } from "./use-row-dialog";

import type { FilteredEmptyProps } from "./list-empty-state";
import type { ListPaginationFooter } from "./list-footer";
import type { DataTableColumnDef } from "./table-features";

interface TestRow {
  readonly id: string;
  readonly name: string;
  readonly count: number | null;
  readonly note: string | null;
}

const columns: DataTableColumnDef<TestRow>[] = [
  { id: "name", accessorKey: "name", header: "Name", enableSorting: false },
  {
    id: "identifier",
    accessorKey: "id",
    header: "ID",
    enableSorting: false,
    meta: { cellType: "id" },
  },
  {
    id: "count",
    accessorKey: "count",
    header: "Count",
    enableSorting: false,
    meta: { cellType: "numeric" },
  },
  // No cellType: absent values keep the renderer's own (blank) output.
  { id: "note", accessorKey: "note", header: "Note", enableSorting: false },
];

const sampleRows: TestRow[] = [
  { id: "upd_123", name: "First", count: 42, note: null },
  { id: "upd_456", name: "Second", count: null, note: "hello" },
];

// A plain anchor stands in for the route-typed `Link` a real page passes:
// TanStack's Link needs a router, and what this view owns is where the link
// goes in the row, not what the caller renders.
const TestTable = ({
  data = sampleRows,
  linked = false,
  emptyMessage,
  filteredEmpty,
  pagination,
}: {
  data?: TestRow[];
  linked?: boolean;
  emptyMessage?: string;
  filteredEmpty?: FilteredEmptyProps;
  pagination?: ListPaginationFooter;
}) => {
  const table = useDataTable({ data, getRowId: (row) => row.id, columns });
  return (
    <DataTableView
      table={table}
      columnsCount={columns.length}
      renderRowLink={
        linked
          ? (row, { className, children }) => (
              <a href={`/rows/${row.id}`} className={className}>
                {children}
              </a>
            )
          : undefined
      }
      emptyMessage={emptyMessage}
      filteredEmpty={filteredEmpty}
      pagination={pagination}
    />
  );
};

/** Stands in for a row menu: what is open lives in the row, as on every list. */
const RowDialog = ({ name }: { name: string }) => {
  const [open, setOpen] = useState(false);
  return open ? (
    <dialog open>Rename {name}</dialog>
  ) : (
    <button
      type="button"
      onClick={() => {
        setOpen(true);
      }}
    >
      Rename {name}
    </button>
  );
};

// Built anew on every render, as by a page whose columns close over ids.
const dialogColumns = (): DataTableColumnDef<TestRow>[] => [
  { id: "actions", header: "", cell: ({ row }) => <RowDialog name={row.original.name} /> },
];

const TableWithDialogs = ({ data }: { data: TestRow[] }) => {
  const table = useDataTable({ data, getRowId: (row) => row.id, columns: dialogColumns() });
  return <DataTableView table={table} columnsCount={1} />;
};

/** A row's menu item, whose dialog the table renders. */
const HostedDialogButton = ({ name }: { name: string }) => {
  const openDialog = useRowDialog();
  return (
    <button
      type="button"
      onClick={() => {
        openDialog(`rename:${name}`, ({ open, onOpenChange }) => (
          <dialog open={open} aria-label={`Rename ${name}`}>
            <input aria-label="Name" />
            <button
              type="button"
              onClick={() => {
                setTimeout(() => {
                  onOpenChange(false);
                }, 20);
              }}
            >
              Save
            </button>
          </dialog>
        ));
      }}
    >
      Rename {name}
    </button>
  );
};

const hostedColumns: DataTableColumnDef<TestRow>[] = [
  { id: "actions", header: "", cell: ({ row }) => <HostedDialogButton name={row.original.name} /> },
];

const TableWithHostedDialogs = ({ data }: { data: TestRow[] }) => {
  const table = useDataTable({ data, getRowId: (row) => row.id, columns: hostedColumns });
  return <DataTableView table={table} columnsCount={1} />;
};

const pendingColumns = (pendingId: string): DataTableColumnDef<TestRow>[] => [
  {
    id: "state",
    header: "State",
    cell: ({ row }) => <span>{row.original.id === pendingId ? "Pending" : "Idle"}</span>,
  },
];

const PendingTable = ({ pendingId }: { pendingId: string }) => {
  const table = useDataTable({
    data: sampleRows,
    getRowId: (row) => row.id,
    columns: pendingColumns(pendingId),
  });
  return <DataTableView table={table} columnsCount={1} />;
};

describe(DataTableView, () => {
  it("keeps an open row dialog on its own row when a refetch moves the row", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TableWithDialogs data={sampleRows} />);
    await user.click(screen.getByRole("button", { name: "Rename First" }));

    rerender(
      <TableWithDialogs
        data={[{ id: "upd_000", name: "Newer", count: 1, note: null }, ...sampleRows]}
      />,
    );

    expect(screen.getByRole("dialog")).toHaveTextContent("Rename First");
    expect(screen.getByRole("button", { name: "Rename Newer" })).toBeInTheDocument();
  });

  it("keeps a dialog and its draft when its row leaves the page", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TableWithHostedDialogs data={sampleRows} />);
    await user.click(screen.getByRole("button", { name: "Rename First" }));
    await user.type(screen.getByLabelText("Name"), "Draft");

    rerender(<TableWithHostedDialogs data={sampleRows.slice(1)} />);

    expect(screen.queryByRole("button", { name: "Rename First" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Rename First" })).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Draft");
  });

  it("lets a dialog close itself late without closing the one opened after it", async () => {
    const user = userEvent.setup();
    render(<TableWithHostedDialogs data={sampleRows} />);
    await user.click(screen.getByRole("button", { name: "Rename First" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Rename Second" }));

    await sleep(40);

    expect(screen.getByRole("dialog", { name: "Rename Second" })).toBeInTheDocument();
  });

  it("re-renders cells when only what the columns close over changes", () => {
    const { rerender } = render(<PendingTable pendingId="none" />);
    expect(screen.getAllByText("Idle")).toHaveLength(2);

    rerender(<PendingTable pendingId="upd_123" />);

    expect(screen.getAllByText("Pending")).toHaveLength(1);
  });

  it("claims no empty list while the count says there are rows on another page", () => {
    const pagination = { page: 1, perPage: 20, entity: "builds", onChange: vi.fn<() => void>() };
    const { rerender } = render(
      <TestTable
        data={[]}
        emptyMessage="No builds yet."
        pagination={{ ...pagination, totalCount: 20 }}
      />,
    );
    expect(screen.queryByText("No builds yet.")).not.toBeInTheDocument();

    rerender(
      <TestTable
        data={[]}
        emptyMessage="No builds yet."
        pagination={{ ...pagination, totalCount: 0 }}
      />,
    );
    expect(screen.getByText("No builds yet.")).toBeInTheDocument();
  });

  it("applies typed-cell presentation to id and numeric cells", () => {
    render(<TestTable />);

    const idCell = screen.getByText("upd_123").closest("td");
    expect(idCell).toHaveClass("font-mono", "text-xs", "text-kumo-subtle");

    const numericCell = screen.getByText("42").closest("td");
    expect(numericCell).toHaveClass("text-right", "tabular-nums");

    // Numeric headers right-align with their cells.
    expect(screen.getByText("Count").closest("th")).toHaveClass("text-right");
    expect(screen.getByText("Name").closest("th")).not.toHaveClass("text-right");
  });

  it("renders an em dash for absent values in typed cells only", () => {
    render(<TestTable />);

    // Second row: count (numeric) is null → em dash; note has no cellType and
    // stays blank, so exactly one em dash renders.
    expect(screen.getAllByText("—")).toHaveLength(1);
  });

  it("makes the row's name the link and adds a chevron-affordance column", () => {
    render(<TestTable linked />);

    const headerRow = screen.getByText("Name").closest("tr")!;
    expect(headerRow.cells).toHaveLength(columns.length + 1);
    const bodyRow = screen.getByText("First").closest("tr")!;
    expect(bodyRow.cells).toHaveLength(columns.length + 1);

    // No column is marked primary here, so the link lands in the first cell.
    const link = screen.getByRole("link", { name: "First" });
    expect(link).toHaveAttribute("href", "/rows/upd_123");
    expect(bodyRow.cells[0]).toContainElement(link);
  });

  it("follows the row's link when the row itself is clicked", async () => {
    const user = userEvent.setup();
    render(<TestTable linked />);
    const link = screen.getByRole("link", { name: "First" });
    const followed = vi.fn<(event: Event) => void>();
    link.addEventListener("click", (event) => {
      // jsdom cannot navigate; stop before it tries.
      event.preventDefault();
      followed(event);
    });

    // A cell that is not the name: the whole row still opens the row.
    await user.click(screen.getByText("42"));

    expect(followed).toHaveBeenCalledTimes(1);
  });

  it("leaves modified clicks to the browser", async () => {
    const user = userEvent.setup();
    render(<TestTable linked />);
    const link = screen.getByRole("link", { name: "First" });
    const followed = vi.fn<(event: Event) => void>();
    link.addEventListener("click", (event) => {
      event.preventDefault();
      followed(event);
    });

    // Cmd-click opens a new tab. Forwarding it would navigate this one as well.
    await user.keyboard("{Meta>}");
    await user.click(screen.getByText("42"));
    await user.keyboard("{/Meta}");

    expect(followed).not.toHaveBeenCalled();
  });

  it("keeps the plain column count for rows that go nowhere", () => {
    render(<TestTable />);

    const headerRow = screen.getByText("Name").closest("tr")!;
    expect(headerRow.cells).toHaveLength(columns.length);
    const bodyRow = screen.getByText("First").closest("tr")!;
    expect(bodyRow.cells).toHaveLength(columns.length);
  });

  it("shows the compact filtered-empty state with a working Clear filters action", async () => {
    const user = userEvent.setup();
    const onClear = vi.fn<() => void>();
    render(
      <TestTable
        data={[]}
        emptyMessage="No builds yet."
        filteredEmpty={{ entity: "builds", isFiltered: true, onClear }}
      />,
    );

    expect(screen.getByText("No builds match your filters.")).toBeInTheDocument();
    expect(screen.queryByText("No builds yet.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("falls back to emptyMessage when no filters are active", () => {
    render(
      <TestTable
        data={[]}
        emptyMessage="No builds yet."
        filteredEmpty={{ entity: "builds", isFiltered: false, onClear: vi.fn<() => void>() }}
      />,
    );

    expect(screen.getByText("No builds yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
  });

  it("keeps the plain emptyMessage row when filteredEmpty is absent", () => {
    render(<TestTable data={[]} emptyMessage="No rows found." />);

    expect(screen.getByText("No rows found.")).toBeInTheDocument();
  });
});
