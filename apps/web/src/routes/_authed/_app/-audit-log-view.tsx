import { auditLogsInfiniteQueryOptions } from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import { DateRangePicker } from "@better-update/ui/components/date-range-picker";
import { Empty } from "@better-update/ui/components/empty";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@better-update/ui/components/table";
import { cn } from "@better-update/ui/lib/utils";
import { ScrollIcon } from "@phosphor-icons/react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { z } from "zod";

import type { DateRange } from "@better-update/ui/components/date-picker";

import { QueryErrorState } from "../../../components/query-error-state";
import { TableSkeleton } from "../../../components/skeletons";
import {
  DataTableFacetedFilter,
  DataTableToolbar,
  enumArrayParam,
  fireAndForget,
  FilteredEmptyState,
  ListPanel,
  ListPanelFooter,
  optionalDateTimeParam,
  PRIMARY_COLUMN_CLASS,
} from "../../../lib/data-table";
import { pluralize } from "../../../lib/pluralize";
import { isResourceType, RESOURCE_FILTER_OPTIONS, RESOURCE_TYPE_VALUES } from "./-audit-log-labels";
import { AuditLogRow } from "./-audit-log-row";

import type { AuditLogEntry } from "./-audit-log-row";

export const auditLogSearchSchema = z.object({
  resourceType: enumArrayParam(RESOURCE_TYPE_VALUES),
  from: optionalDateTimeParam(),
  to: optionalDateTimeParam(),
});

export type AuditLogSearch = z.infer<typeof auditLogSearchSchema>;

const parseDateRange = (search: AuditLogSearch): DateRange | undefined => {
  if (!search.from || !search.to) {
    return undefined;
  }
  return { from: new Date(search.from), to: new Date(search.to) };
};

const EmptyState = ({ scopeLabel }: { scopeLabel: string }) => (
  <Empty
    icon={<ScrollIcon className="text-kumo-inactive size-10" />}
    title="No activity yet"
    description={`Actions performed in ${scopeLabel} will appear here.`}
  />
);

const AuditLogTable = ({
  items,
  projectSlug,
  hasMore,
  isPlaceholderData,
  isLoadingMore,
  isLoadMoreError,
  onLoadMore,
}: {
  items: readonly AuditLogEntry[];
  projectSlug: string | undefined;
  hasMore: boolean;
  /** Rows of the filters before, dimmed while the ones asked for load. */
  isPlaceholderData: boolean;
  isLoadingMore: boolean;
  isLoadMoreError: boolean;
  onLoadMore: () => void;
}) => (
  <ListPanel className={cn("transition-opacity", isPlaceholderData ? "opacity-60" : "opacity-100")}>
    {/* Headers never wrap, the same rule the shared list view follows: the
        primary column has already taken the width the others would use. */}
    <Table className="[&_th]:whitespace-nowrap">
      <TableHeader>
        <TableRow>
          <TableHead>Action</TableHead>
          <TableHead className={PRIMARY_COLUMN_CLASS}>Resource</TableHead>
          <TableHead>Actor</TableHead>
          <TableHead className="text-right">When</TableHead>
          <TableHead className="w-16 pe-4" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((entry) => (
          <AuditLogRow key={entry.id} entry={entry} projectSlug={projectSlug} />
        ))}
      </TableBody>
    </Table>
    {/* The closing bar is always there, like every other list: an infinite
        log still owes the reader a count of what it has loaded so far. */}
    <ListPanelFooter>
      <div className="flex w-full items-center justify-between gap-4">
        <span className="text-kumo-subtle text-xs tabular-nums">
          {hasMore ? "First " : ""}
          {items.length} {pluralize(items.length, "event")}
        </span>
        {hasMore ? (
          <div className="flex items-center gap-3">
            {isLoadMoreError ? (
              <span role="alert" className="text-kumo-subtle text-xs">
                Could not load more events.
              </span>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              disabled={isPlaceholderData}
              onClick={onLoadMore}
              loading={isLoadingMore}
            >
              {isLoadMoreError ? "Try again" : "Load more"}
            </Button>
          </div>
        ) : null}
      </div>
    </ListPanelFooter>
  </ListPanel>
);

export interface AuditLogViewProps {
  readonly orgId: string;
  readonly projectId?: string;
  /**
   * Present only on a project's log, where every row belongs to one project and
   * a resource id is enough to build a path. The organization log spans projects
   * and an entry records no slug, so its rows stay unlinked.
   */
  readonly projectSlug?: string;
  readonly scopeLabel: string;
  readonly search: AuditLogSearch;
  readonly onChangeSearch: (next: AuditLogSearch) => void;
}

export const AuditLogView = ({
  orgId,
  projectId,
  projectSlug,
  scopeLabel,
  search,
  onChangeSearch,
}: AuditLogViewProps) => {
  const { resourceType, from, to } = search;
  const dateRange = parseDateRange(search);

  const filters = {
    ...(projectId ? { projectId } : {}),
    ...(resourceType.length > 0 ? { resourceType } : {}),
    ...(from && to ? { from, to } : {}),
  };

  const {
    data,
    error,
    fetchNextPage,
    isFetchNextPageError,
    isFetchingNextPage,
    isPlaceholderData,
    refetch,
  } = useInfiniteQuery({
    ...auditLogsInfiniteQueryOptions(orgId, filters),
    placeholderData: keepPreviousData,
  });

  const handleResourceTypeChange = (next: readonly string[]): void => {
    onChangeSearch({ ...search, resourceType: next.filter(isResourceType) });
  };

  const handleDateRangeChange = (range: DateRange | undefined): void => {
    onChangeSearch({
      ...search,
      ...(range?.from ? { from: range.from.toISOString() } : { from: undefined }),
      ...(range?.to ? { to: range.to.toISOString() } : { to: undefined }),
    });
  };

  const isFiltered = resourceType.length > 0 || dateRange !== undefined;

  const handleReset = (): void => {
    onChangeSearch({ resourceType: [], from: undefined, to: undefined });
  };

  const renderContent = () => {
    if (error && !data) {
      return <QueryErrorState error={error} onRetry={refetch} />;
    }
    const items = data?.pages.flatMap((page) => page.items) ?? [];
    // An empty log kept from the filters before says nothing about these ones.
    if (!data || (isPlaceholderData && items.length === 0)) {
      return <TableSkeleton columns={5} rows={6} hasFooter={false} />;
    }
    if (items.length === 0) {
      return isFiltered ? (
        <ListPanel>
          <FilteredEmptyState entity="events" onClear={handleReset} />
        </ListPanel>
      ) : (
        <EmptyState scopeLabel={scopeLabel} />
      );
    }
    return (
      <AuditLogTable
        items={items}
        projectSlug={projectSlug}
        // Read from the pages on screen: the query's own `hasNextPage` is about
        // the filters still loading while these rows stand in.
        hasMore={Boolean(data.pages.at(-1)?.nextCursor)}
        isPlaceholderData={isPlaceholderData}
        isLoadingMore={isFetchingNextPage}
        // The error of the attempt before stands until the next one succeeds.
        isLoadMoreError={isFetchNextPageError && !isFetchingNextPage}
        onLoadMore={() => {
          fireAndForget(fetchNextPage());
        }}
      />
    );
  };

  return (
    <div className="flex w-full flex-col gap-4">
      <DataTableToolbar isFiltered={isFiltered} onReset={handleReset}>
        <DataTableFacetedFilter
          title="Resource"
          options={RESOURCE_FILTER_OPTIONS}
          selected={resourceType}
          onChange={handleResourceTypeChange}
        />
        <DateRangePicker
          value={dateRange}
          onChange={handleDateRangeChange}
          placeholder="Date range"
          triggerVariant="filter"
        />
      </DataTableToolbar>

      {renderContent()}
    </div>
  );
};
