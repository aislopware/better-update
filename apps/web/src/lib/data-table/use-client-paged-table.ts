import type { RowData } from "@tanstack/react-table";

import { PAGE_SIZE } from "./compute-pagination";
import { useDataTable } from "./table-features";
import { clientPaginationFooter, useClientPagination } from "./use-client-pagination";

import type { DataTableOptions } from "./table-features";

/**
 * A table that holds the whole list, sorts it, and pages the result itself.
 * `useClientPagination` alone would slice before the sort.
 *
 * The page belongs to the reader. The table's own reset fires whenever `data` is
 * a new array, so a role change or a background refetch would send them back to
 * page 1. Here only a new sort does. Key the component by its filters to reset
 * on those as well.
 */
export const useClientPagedTable = <TData extends RowData>(
  options: DataTableOptions<TData>,
  noun: string,
) => {
  const paging = useClientPagination(options.data, noun);
  const table = useDataTable({
    ...options,
    manualPagination: false,
    autoResetPageIndex: false,
    state: {
      ...options.state,
      pagination: { pageIndex: paging.safePage - 1, pageSize: PAGE_SIZE },
    },
    onSortingChange: (updater) => {
      paging.setPage(1);
      options.onSortingChange?.(updater);
    },
  });
  return { table, pagination: clientPaginationFooter(paging) };
};
