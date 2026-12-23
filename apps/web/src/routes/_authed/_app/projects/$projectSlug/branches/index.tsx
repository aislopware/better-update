import { branchesQueryOptions } from "@better-update/api-client/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import type { BranchSortColumn } from "@better-update/api-client/react";

import { CreateBranchDialog } from "../-create-branch-dialog";
import { PageHeader } from "../../../../../../components/page-header";
import { QueryErrorState } from "../../../../../../components/query-error-state";
import { TableSkeleton } from "../../../../../../components/skeletons";
import {
  DataTableToolbar,
  DataTableView,
  IN_PLACE,
  PAGE_SIZE,
  PageOverflowRedirect,
  computePagination,
  fireAndForget,
  pageParam,
  queryParam,
  sortParam,
  useDataTable,
  useDataTableSearch,
  useDebouncedSearch,
} from "../../../../../../lib/data-table";
import { pluralize } from "../../../../../../lib/pluralize";
import { BranchesEmptyState, buildBranchColumns } from "./-branches-table";

const SEARCH_DEBOUNCE_MS = 300;

const SORT_COLUMNS = [
  "name",
  "createdAt",
  "updateCount",
] as const satisfies readonly BranchSortColumn[];

const DEFAULT_SORT = "-createdAt" as const;

const branchesSearchSchema = z.object({
  page: pageParam(),
  sort: sortParam(DEFAULT_SORT),
  query: queryParam(),
});

const BranchesPage = () => {
  const { activeOrg, project } = Route.useRouteContext();
  const { projectSlug } = Route.useParams();
  const orgId = activeOrg.id;
  const projectId = project.id;

  const { page, sort, query: urlQuery } = Route.useSearch();
  const navigate = Route.useNavigate();

  const { sorting, apiSort, onSortingChange, onPageChange } = useDataTableSearch({
    sortColumns: SORT_COLUMNS,
    defaultSort: DEFAULT_SORT,
    sort,
    navigate,
  });

  const { draft: searchDraft, setDraft: handleSearchChange } = useDebouncedSearch({
    initial: urlQuery,
    delayMs: SEARCH_DEBOUNCE_MS,
    onCommit: (value) => {
      fireAndForget(
        navigate({
          ...IN_PLACE,
          search: (prev) => ({ ...prev, query: value, page: 1 }),
          replace: true,
        }),
      );
    },
  });

  const handleReset = () => {
    handleSearchChange("");
    fireAndForget(
      navigate({
        ...IN_PLACE,
        search: (prev) => ({ ...prev, query: "", page: 1 }),
      }),
    );
  };

  const { data, error, isFetching, isPlaceholderData, isLoading, refetch } = useQuery({
    ...branchesQueryOptions(orgId, projectId, {
      page,
      limit: PAGE_SIZE,
      ...(urlQuery ? { query: urlQuery } : {}),
      sort: apiSort,
    }),
    placeholderData: keepPreviousData,
  });

  const columns = buildBranchColumns(orgId, projectId);
  const tableData = [...(data?.items ?? [])];

  const table = useDataTable({
    data: tableData,
    getRowId: (branch) => branch.id,
    columns: [...columns],
    state: { sorting },
    onSortingChange,
    manualSorting: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
  });

  const createCta = <CreateBranchDialog orgId={orgId} projectId={projectId} />;

  if (isLoading || data === undefined) {
    return (
      <div className="flex w-full flex-col gap-4">
        <PageHeader
          title="Branches"
          description="Where updates land when published. A channel points at a branch to serve it."
          actions={createCta}
        />
        {error ? (
          <QueryErrorState error={error} onRetry={refetch} />
        ) : (
          <TableSkeleton columns={5} rows={5} />
        )}
      </div>
    );
  }

  const { safePage } = computePagination(data.total, page);
  const isFiltered = urlQuery.length > 0 || searchDraft.length > 0;

  const showsGlobalEmpty = !isPlaceholderData && data.total === 0 && !isFiltered;

  if (showsGlobalEmpty) {
    return (
      <div className="flex w-full flex-col gap-4">
        <PageHeader
          title="Branches"
          description="Where updates land when published. A channel points at a branch to serve it."
          actions={createCta}
        />
        <BranchesEmptyState />
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-4">
      <PageHeader
        title="Branches"
        description="Where updates land when published. A channel points at a branch to serve it."
        actions={createCta}
      />
      <DataTableToolbar
        search={{
          value: searchDraft,
          onChange: handleSearchChange,
          placeholder: "Search branches…",
        }}
        isFiltered={isFiltered}
        onReset={handleReset}
      />
      <PageOverflowRedirect
        page={page}
        safePage={safePage}
        isFetching={isFetching}
        isPlaceholderData={isPlaceholderData}
      />
      <DataTableView
        table={table}
        columnsCount={columns.length}
        isPlaceholderData={isPlaceholderData}
        pagination={{
          page: safePage,
          perPage: PAGE_SIZE,
          totalCount: data.total,
          entity: pluralize(data.total, "branch", "branches"),
          isFiltered: urlQuery.length > 0,
          onChange: onPageChange,
        }}
        // A branch has no page of its own — what it *is* is the updates that
        // landed on it, so the row goes to that list already filtered. Without
        // this the row was a dead end and the count beside it a number the
        // reader had to go re-create by hand in the Updates filter.
        renderRowLink={(branch, { className, children }) => (
          <Link
            to="/projects/$projectSlug/updates"
            params={{ projectSlug }}
            search={{ page: 1, sort: "-createdAt" as const, branchId: [branch.id] }}
            className={className}
          >
            {children}
          </Link>
        )}
        filteredEmpty={{ entity: "branches", isFiltered, onClear: handleReset }}
      />
    </div>
  );
};

export const Route = createFileRoute("/_authed/_app/projects/$projectSlug/branches/")({
  validateSearch: branchesSearchSchema,
  component: BranchesPage,
});
