import {
  appleTeamsQueryOptions,
  devicesQueryOptions,
  registrationRequestsQueryOptions,
} from "@better-update/api-client/react";
import { Banner } from "@better-update/ui/components/banner";
import { Empty } from "@better-update/ui/components/empty";
import { DeviceMobileIcon, WarningIcon } from "@phosphor-icons/react";
import { keepPreviousData, usePrefetchQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import type { DeviceClassValue, DeviceSortColumn } from "@better-update/api-client/react";
import type { ReactNode } from "react";

import { formatAppleTeamLabel, indexAppleTeamsById } from "../-credentials-utils";
import { PageHeader } from "../../../../components/page-header";
import { QueryErrorState } from "../../../../components/query-error-state";
import { FilterBarSkeleton, TableSkeleton } from "../../../../components/skeletons";
import { assertCapability } from "../../../../lib/access";
import {
  DataTableFacetedFilter,
  DataTableToolbar,
  DataTableView,
  DataTableViewOptions,
  IN_PLACE,
  PAGE_SIZE,
  PageOverflowRedirect,
  computePagination,
  enumArrayParam,
  fireAndForget,
  freeStringArrayParam,
  pageParam,
  queryParam,
  sortParam,
  useDataTable,
  useDataTableSearch,
  useDebouncedSearch,
} from "../../../../lib/data-table";
import { pluralize } from "../../../../lib/pluralize";
import { buildDeviceColumns } from "./-devices-columns";
import { InviteDeviceDialog } from "./-invite-dialog";
import { PendingInvitesList } from "./-pending-invites-list";
import { RegisterDeviceDialog } from "./-register-dialog";

const SEARCH_DEBOUNCE_MS = 300;

// Class left the table when the model moved under the name, so it left the
// sort menu with it — what stays sortable is what has a header to click.
const SORT_COLUMNS = ["name", "createdAt"] as const satisfies readonly DeviceSortColumn[];

const DEFAULT_SORT = "-createdAt" as const;

const DEVICE_CLASSES = ["IPHONE", "IPAD", "MAC", "UNKNOWN"] as const;

const SYNC_STATES = ["synced", "unsynced"] as const;

type SyncStateValue = (typeof SYNC_STATES)[number];

const devicesSearchSchema = z.object({
  page: pageParam(),
  sort: sortParam(DEFAULT_SORT),
  query: queryParam(),
  deviceClass: enumArrayParam(DEVICE_CLASSES),
  appleTeamId: freeStringArrayParam(),
  synced: enumArrayParam(SYNC_STATES),
});

// Faceted-filter options — an empty selection means "all classes" (deviceClass
// param unset), so there is no "ALL" pseudo-option.
const CLASS_FILTER_OPTIONS = [
  { value: "IPHONE", label: "iPhone" },
  { value: "IPAD", label: "iPad" },
  { value: "MAC", label: "Mac" },
  { value: "UNKNOWN", label: "Unknown" },
] as const;

// Both selected = both states = no filter, so there is no "ALL" pseudo-option
// here either; a single selection maps onto the API's boolean `synced` param.
const SYNC_FILTER_OPTIONS = [
  { value: "synced", label: "Synced" },
  { value: "unsynced", label: "Not synced" },
] as const;

const isDeviceClass = (value: unknown): value is DeviceClassValue =>
  (DEVICE_CLASSES as readonly unknown[]).includes(value);

const isSyncState = (value: unknown): value is SyncStateValue =>
  (SYNC_STATES as readonly unknown[]).includes(value);

// Low-value columns opted into hiding via DataTableViewOptions. Applied here
// (not in -devices-columns) so the shared column defs stay presentation-neutral.
const HIDEABLE_COLUMN_IDS = new Set(["appleSync", "createdAt"]);

const EmptyState = ({ orgId, inviteCta }: { orgId: string; inviteCta: ReactNode }) => (
  <Empty
    icon={<DeviceMobileIcon className="text-kumo-inactive size-10" />}
    title="No devices registered"
    description="Register an Apple device UDID, or send an invite link for self-service enrollment via iOS Safari."
    contents={
      <div className="flex items-center gap-2">
        <RegisterDeviceDialog orgId={orgId} />
        {inviteCta}
      </div>
    }
  />
);

const DevicesSkeleton = () => (
  <div className="flex flex-col gap-3">
    <FilterBarSkeleton hasSearch selectCount={4} />
    <TableSkeleton columns={6} rows={5} />
  </div>
);

const unsyncedProbeOptions = (orgId: string) =>
  devicesQueryOptions(orgId, { limit: 1, synced: false });

// Standing warning above the table when any visible device is missing its
// Apple portal registration: such devices are absent from ad-hoc provisioning
// profiles until a `devices sync` runs. Counted with a one-row probe query
// (only `total` matters) so the warning is independent of the table's current
// filters and pagination; team visibility scoping still applies server-side.
const UnsyncedDevicesBanner = ({ orgId }: { orgId: string }) => {
  const { data } = useQuery(unsyncedProbeOptions(orgId));
  const count = data?.total ?? 0;
  if (count === 0) {
    return null;
  }
  return (
    <Banner
      variant="alert"
      icon={<WarningIcon weight="fill" />}
      title={`${String(count)} ${pluralize(count, "device")} not synced with Apple`}
      description={
        <>
          Devices without an Apple Developer portal registration are left out of ad-hoc provisioning
          profiles. Run{" "}
          <code className="bg-kumo-recessed rounded px-1 py-0.5 font-mono text-xs">
            better-update devices sync
          </code>{" "}
          to register them.
        </>
      }
    />
  );
};

const DevicesContent = () => {
  const { activeOrg } = Route.useRouteContext();
  const orgId = activeOrg.id;
  const routeNavigate = Route.useNavigate();
  const { page, sort, query: urlQuery, deviceClass, appleTeamId, synced } = Route.useSearch();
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

  // Single navigate helper for every filter mutation — patches the given search
  // params and returns to page 1.
  const applyFilters = (patch: {
    readonly query?: string;
    readonly deviceClass?: DeviceClassValue[];
    readonly appleTeamId?: string[];
    readonly synced?: SyncStateValue[];
  }): void => {
    fireAndForget(
      routeNavigate({
        ...IN_PLACE,
        search: (prev) => ({ ...prev, ...patch, page: 1 }),
      }),
    );
  };

  // Teams only label the rows, so the table does not wait for them.
  const { data: teamList } = useQuery(appleTeamsQueryOptions(orgId));
  const teams = teamList?.items ?? [];
  const teamsById = indexAppleTeamsById(teams);
  const teamOptions = teams.map((team) => ({
    value: team.id,
    label: formatAppleTeamLabel(team),
  }));

  // Selecting both sync states filters nothing, so only a single selection
  // narrows the list (the API param is a boolean).
  const syncedFilter = synced.length === 1 ? synced[0] === "synced" : undefined;

  const { data, error, isFetching, isPlaceholderData, isLoading, refetch } = useQuery({
    ...devicesQueryOptions(orgId, {
      page,
      limit: PAGE_SIZE,
      ...(deviceClass.length > 0 ? { deviceClass } : {}),
      ...(appleTeamId.length > 0 ? { appleTeamId } : {}),
      ...(syncedFilter === undefined ? {} : { synced: syncedFilter }),
      ...(urlQuery ? { query: urlQuery } : {}),
      sort: apiSort,
    }),
    placeholderData: keepPreviousData,
  });

  // buildDeviceColumns returns fresh column objects per call, so assigning the
  // hideable flag in place is safe (no shared defs are mutated).
  const columns = buildDeviceColumns(orgId, teamsById).map((column) =>
    column.id !== undefined && HIDEABLE_COLUMN_IDS.has(column.id)
      ? Object.assign(column, { enableHiding: true })
      : column,
  );
  const tableData = [...(data?.items ?? [])];

  const table = useDataTable({
    data: tableData,
    getRowId: (device) => device.id,
    columns: [...columns],
    state: { sorting },
    onSortingChange,
    manualSorting: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
  });

  const filtersActive =
    deviceClass.length > 0 || appleTeamId.length > 0 || synced.length > 0 || urlQuery.length > 0;

  if (isLoading || data === undefined) {
    if (error) {
      return <QueryErrorState error={error} onRetry={refetch} />;
    }
    return <DevicesSkeleton />;
  }

  if (!isPlaceholderData && data.total === 0 && !filtersActive && searchDraft.length === 0) {
    return (
      <>
        <PendingInvitesList orgId={orgId} />
        <EmptyState orgId={orgId} inviteCta={<InviteDeviceDialog orgId={orgId} />} />
      </>
    );
  }

  const { safePage } = computePagination(data.total, page);

  return (
    <div className="flex flex-col gap-3">
      <UnsyncedDevicesBanner orgId={orgId} />
      <DataTableToolbar
        search={{
          value: searchDraft,
          onChange: handleSearchChange,
          placeholder: "Search by name or UDID…",
        }}
        isFiltered={filtersActive}
        onReset={() => {
          handleSearchChange("");
          applyFilters({ query: "", deviceClass: [], appleTeamId: [], synced: [] });
        }}
        actions={<DataTableViewOptions table={table} />}
      >
        <DataTableFacetedFilter
          title="Class"
          options={CLASS_FILTER_OPTIONS}
          selected={deviceClass}
          onChange={(next) => {
            applyFilters({ deviceClass: next.filter(isDeviceClass) });
          }}
        />
        <DataTableFacetedFilter
          title="Team"
          options={teamOptions}
          selected={appleTeamId}
          onChange={(next) => {
            applyFilters({ appleTeamId: [...next] });
          }}
        />
        <DataTableFacetedFilter
          title="Apple sync"
          options={SYNC_FILTER_OPTIONS}
          selected={synced}
          onChange={(next) => {
            applyFilters({ synced: next.filter(isSyncState) });
          }}
        />
      </DataTableToolbar>
      <PendingInvitesList orgId={orgId} />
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
          entity: pluralize(data.total, "device"),
          isFiltered: filtersActive,
          onChange: onPageChange,
        }}
        emptyMessage="No devices match your filters."
      />
    </div>
  );
};

const Devices = () => {
  const { activeOrg } = Route.useRouteContext();
  const orgId = activeOrg.id;
  // The invites and the banner mount only next to a loaded table; asking for
  // their data now keeps them from starting a round trip of their own after it.
  usePrefetchQuery(registrationRequestsQueryOptions(orgId, true));
  usePrefetchQuery(unsyncedProbeOptions(orgId));

  const headerActions = (
    <>
      <InviteDeviceDialog orgId={orgId} />
      <RegisterDeviceDialog orgId={orgId} />
    </>
  );
  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader
        title="Apple devices"
        description="Register UDIDs or invite team members to enroll their devices for ad-hoc builds."
        actions={headerActions}
      />
      <DevicesContent />
    </div>
  );
};

export const Route = createFileRoute("/_authed/_app/apple-devices/")({
  validateSearch: devicesSearchSchema,
  beforeLoad: async ({ context }) => {
    await assertCapability(context.queryClient, context.activeOrg.id, "canViewDevices");
  },
  component: Devices,
});
