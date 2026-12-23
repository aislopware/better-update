import {
  buildCompatibilityMatrixQueryOptions,
  buildsQueryOptions,
} from "@better-update/api-client/react";
import { Empty } from "@better-update/ui/components/empty";
import { PackageIcon } from "@phosphor-icons/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import type { BuildCompatibilityMatrixResult, BuildWithArtifact } from "@better-update/api";
import type {
  BuildAudience,
  BuildDistribution,
  BuildPlatformValue,
  BuildSortColumn,
  BuildsFilters,
} from "@better-update/api-client/react";

import { CompatibilityMatrix } from "../-compatibility-matrix";
import { CliCommandBlock } from "../../../../../../components/cli-command-block";
import { PageHeader } from "../../../../../../components/page-header";
import { QueryErrorState } from "../../../../../../components/query-error-state";
import {
  FilterBarSkeleton,
  TablePanelSkeleton,
  TableSkeleton,
} from "../../../../../../components/skeletons";
import {
  DataTableToolbar,
  DataTableView,
  DataTableViewOptions,
  IN_PLACE,
  PAGE_SIZE,
  PageOverflowRedirect,
  PinnedFilterChip,
  computePagination,
  enumArrayParam,
  fireAndForget,
  optionalStringParam,
  pageParam,
  queryParam,
  sortParam,
  useDataTable,
  useDataTableSearch,
  useDebouncedSearch,
  withoutPinnedColumns,
} from "../../../../../../lib/data-table";
import { pluralize } from "../../../../../../lib/pluralize";
import { buildBuildsColumns } from "./-builds-columns";
import { BuildsFilterBar } from "./-builds-view";

const SORT_COLUMNS = [
  "createdAt",
  "platform",
  "distribution",
  "runtimeVersion",
  "appVersion",
] as const satisfies readonly BuildSortColumn[];

const DEFAULT_SORT = "-createdAt" as const;

const PLATFORMS = [
  "ios",
  "android",
  "macos",
  "windows",
  "linux",
] as const satisfies readonly BuildPlatformValue[];
const DISTRIBUTIONS = [
  "app-store",
  "ad-hoc",
  "development",
  "enterprise",
  "simulator",
  "play-store",
  "direct",
  "developer-id",
] as const satisfies readonly BuildDistribution[];
const AUDIENCES = ["internal", "store"] as const satisfies readonly BuildAudience[];

const SEARCH_DEBOUNCE_MS = 300;

const buildsSearchSchema = z.object({
  page: pageParam(),
  sort: sortParam(DEFAULT_SORT),
  platform: enumArrayParam(PLATFORMS),
  distribution: enumArrayParam(DISTRIBUTIONS),
  audience: enumArrayParam(AUDIENCES),
  // Set by following a runtime into its builds, never picked here — the
  // toolbar shows it as a chip that can only be dropped.
  runtimeVersion: optionalStringParam(),
  query: queryParam(),
});

const BuildsEmptyState = () => (
  <Empty
    icon={<PackageIcon className="text-kumo-inactive size-10" />}
    title="No builds yet"
    description="Build and upload a binary from your app repo — it shows up here with its runtime compatibility."
    contents={<CliCommandBlock commands={["better-update build"]} />}
  />
);

/** Loads and fails in its own slot: the table below has rows without it. */
const BuildsCompatibility = ({
  builds,
  matrix,
  error,
  refetch,
}: {
  builds: readonly BuildWithArtifact[];
  matrix: typeof BuildCompatibilityMatrixResult.Type | undefined;
  error: Error | null;
  refetch: () => Promise<unknown>;
}) => {
  if (matrix) {
    return (
      <CompatibilityMatrix
        builds={builds}
        matrix={matrix}
        missingRuntimeVersions={matrix.missingRuntimeVersions}
      />
    );
  }
  return error ? (
    <QueryErrorState error={error} onRetry={refetch} />
  ) : (
    <TablePanelSkeleton columns={4} rows={3} />
  );
};

const isBuildDistribution = (value: string | undefined): value is BuildDistribution =>
  value !== undefined && (DISTRIBUTIONS as readonly string[]).includes(value);

// audience is a two-value enum, so "both selected" ≡ no filter and the API
// keeps its single-value param; platform and distribution are true multi
// filters (every platform selected is sent as-is — it matches everything).
const filterParams = ({
  platform,
  distribution,
  audience,
  runtimeVersion,
  query,
}: Omit<z.infer<typeof buildsSearchSchema>, "page" | "sort">): BuildsFilters => ({
  ...(platform.length > 0 ? { platform } : {}),
  ...(distribution.length > 0 ? { distribution } : {}),
  ...(audience.length === 1 ? { audience: audience[0] } : {}),
  ...(runtimeVersion ? { runtimeVersion } : {}),
  ...(query ? { query } : {}),
});

const BuildsPage = () => {
  const { activeOrg, project } = Route.useRouteContext();
  const orgId = activeOrg.id;
  const { id: projectId, slug: projectSlug } = project;
  const routeNavigate = Route.useNavigate();

  const {
    page,
    sort,
    platform,
    distribution,
    audience,
    runtimeVersion,
    query: urlQuery,
  } = Route.useSearch();
  const { sorting, apiSort, onSortingChange, onPageChange } = useDataTableSearch({
    sortColumns: SORT_COLUMNS,
    defaultSort: DEFAULT_SORT,
    sort,
    navigate: routeNavigate,
  });

  const { draft: searchDraft, setDraft: handleSearchChange } = useDebouncedSearch({
    initial: urlQuery,
    delayMs: SEARCH_DEBOUNCE_MS,
    onCommit: (value) => {
      fireAndForget(
        routeNavigate({
          ...IN_PLACE,
          search: (prev) => ({ ...prev, query: value, page: 1 }),
          replace: true,
        }),
      );
    },
  });

  const handlePlatformChange = (next: readonly BuildPlatformValue[]) => {
    fireAndForget(
      routeNavigate({
        ...IN_PLACE,
        search: (prev) => ({ ...prev, platform: [...next], page: 1 }),
      }),
    );
  };

  const handleDistributionChange = (value: readonly string[]) => {
    const next = value.filter(isBuildDistribution);
    fireAndForget(
      routeNavigate({
        ...IN_PLACE,
        search: (prev) => ({ ...prev, distribution: next, page: 1 }),
      }),
    );
  };

  const handleAudienceChange = (next: readonly BuildAudience[]) => {
    fireAndForget(
      routeNavigate({
        ...IN_PLACE,
        search: (prev) => ({ ...prev, audience: [...next], page: 1 }),
      }),
    );
  };

  const handleReset = () => {
    handleSearchChange("");
    fireAndForget(
      routeNavigate({
        ...IN_PLACE,
        search: (prev) => ({
          ...prev,
          platform: [],
          distribution: [],
          audience: [],
          runtimeVersion: undefined,
          query: "",
          page: 1,
        }),
      }),
    );
  };

  const { data, error, isFetching, isPlaceholderData, isLoading, refetch } = useQuery({
    ...buildsQueryOptions(orgId, projectId, {
      page,
      limit: PAGE_SIZE,
      ...filterParams({ platform, distribution, audience, runtimeVersion, query: urlQuery }),
      sort: apiSort,
    }),
    placeholderData: keepPreviousData,
  });
  // Read here rather than in the panel, so it is requested along with the list.
  const matrixQuery = useQuery(buildCompatibilityMatrixQueryOptions(orgId, projectId));

  const columns = withoutPinnedColumns(buildBuildsColumns(orgId, projectId), {
    platform: platform.length === 1,
    distribution: distribution.length === 1,
    audience: audience.length === 1,
    runtimeVersion: runtimeVersion !== undefined,
  });
  const tableData = [...(data?.items ?? [])];

  const table = useDataTable({
    data: tableData,
    getRowId: (build) => build.id,
    columns: [...columns],
    // Secondary numeric columns stay opt-in (View options) so the table fits
    // without horizontal scroll.
    initialState: { columnVisibility: { size: false } },
    state: { sorting },
    onSortingChange,
    manualSorting: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
  });

  if (isLoading || data === undefined) {
    return (
      <div className="flex w-full flex-col gap-4">
        <PageHeader
          title="Builds"
          description="Native binaries this project has produced, and which channels can update each one."
        />
        {error ? (
          <QueryErrorState error={error} onRetry={refetch} />
        ) : (
          <>
            <FilterBarSkeleton hasSearch selectCount={3} />
            <TableSkeleton columns={7} rows={6} />
          </>
        )}
      </div>
    );
  }

  const filtersActive =
    platform.length > 0 ||
    distribution.length > 0 ||
    audience.length > 0 ||
    runtimeVersion !== undefined ||
    urlQuery.length > 0;

  if (!isPlaceholderData && data.total === 0 && !filtersActive && searchDraft.length === 0) {
    return (
      <div className="flex w-full flex-col gap-4">
        <PageHeader
          title="Builds"
          description="Native binaries this project has produced, and which channels can update each one."
        />
        <BuildsEmptyState />
      </div>
    );
  }

  const { safePage } = computePagination(data.total, page);

  return (
    <div className="flex w-full flex-col gap-4">
      <PageHeader
        title="Builds"
        description="Native binaries this project has produced, and which channels can update each one."
      />
      <BuildsCompatibility
        builds={tableData}
        matrix={matrixQuery.data}
        error={matrixQuery.error}
        refetch={matrixQuery.refetch}
      />
      <DataTableToolbar
        search={{
          value: searchDraft,
          onChange: handleSearchChange,
          placeholder: "Search by message, commit or branch…",
        }}
        isFiltered={filtersActive || searchDraft.length > 0}
        onReset={handleReset}
        actions={<DataTableViewOptions table={table} />}
      >
        <BuildsFilterBar
          platformFilter={platform}
          distributionFilter={distribution}
          audienceFilter={audience}
          onPlatformFilter={handlePlatformChange}
          onDistributionFilter={handleDistributionChange}
          onAudienceFilter={handleAudienceChange}
        />
        {runtimeVersion === undefined ? null : (
          <PinnedFilterChip
            label="Runtime"
            value={`v${runtimeVersion}`}
            onClear={() => {
              fireAndForget(
                routeNavigate({
                  ...IN_PLACE,
                  search: (prev) => ({ ...prev, runtimeVersion: undefined, page: 1 }),
                }),
              );
            }}
          />
        )}
      </DataTableToolbar>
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
          entity: pluralize(data.total, "build"),
          isFiltered: filtersActive,
          onChange: onPageChange,
        }}
        emptyMessage="No builds match your filters."
        renderRowLink={(build, { className, children }) => (
          <Link
            to="/projects/$projectSlug/builds/$buildId"
            params={{ projectSlug, buildId: build.id }}
            className={className}
          >
            {children}
          </Link>
        )}
      />
    </div>
  );
};

export const Route = createFileRoute("/_authed/_app/projects/$projectSlug/builds/")({
  validateSearch: buildsSearchSchema,
  component: BuildsPage,
});
