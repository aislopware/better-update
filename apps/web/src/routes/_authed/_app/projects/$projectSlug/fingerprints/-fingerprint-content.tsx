import { buildsQueryOptions, updatesQueryOptions } from "@better-update/api-client/react";
import { Badge } from "@better-update/ui/components/badge";
import { Empty } from "@better-update/ui/components/empty";
import { cn } from "@better-update/ui/lib/utils";
import { CloudArrowUpIcon, PackageIcon } from "@phosphor-icons/react";
import { keepPreviousData, useQuery, useSuspenseQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import type { ReactNode } from "react";

import {
  DistributionIndicator,
  PlatformIndicator,
} from "../../../../../../components/attribute-badges";
import { DetailHeader } from "../../../../../../components/detail-header";
import { QueryErrorState } from "../../../../../../components/query-error-state";
import { PanelTitle, TablePanel } from "../../../../../../components/table-panel";
import { CopyableId } from "../../../../../../lib/copy-button";
import { computePagination, PAGE_SIZE } from "../../../../../../lib/data-table";
import { ROW_LINK_DIVIDED } from "../../../../../../lib/panel-links";
import { pluralize } from "../../../../../../lib/pluralize";
import { RelativeTime } from "../../../../../../lib/relative-time";

interface FingerprintScope {
  readonly orgId: string;
  readonly projectId: string;
  readonly projectSlug: string;
  readonly hash: string;
}

/** One panel page. The fingerprint outlives many OTA releases, so the server pages. */
const panelFilters = (hash: string, page: number) => ({
  fingerprintHash: hash,
  page,
  limit: PAGE_SIZE,
});

/**
 * The page a panel should show: the last one there is, once the server has said
 * that the list no longer reaches the current one. Other rows standing in, or an
 * answer still being refetched, do not say how long the list is now.
 */
const pageInRange = (
  page: number,
  query: {
    readonly data: { readonly total: number } | undefined;
    readonly isFetching: boolean;
    readonly isPlaceholderData: boolean;
  },
): number =>
  query.data === undefined || query.isFetching || query.isPlaceholderData
    ? page
    : computePagination(query.data.total, page).safePage;

/** Row shell shared by the two panels: name on top, quiet facts under it, time trailing. */
const ROW_CLASS = cn(ROW_LINK_DIVIDED, "flex items-center justify-between gap-3 px-4 py-3");

const RowBody = ({
  name,
  facts,
  createdAt,
}: {
  name: string;
  facts: ReactNode;
  createdAt: string;
}) => (
  <>
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-sm font-medium">{name}</span>
      <span className="text-kumo-subtle flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {facts}
      </span>
    </div>
    <RelativeTime value={createdAt} className="text-kumo-subtle shrink-0 text-xs" />
  </>
);

const FingerprintPanel = <Item,>({
  title,
  noun,
  page,
  setPage,
  query,
  renderRow,
}: {
  title: ReactNode;
  noun: string;
  page: number;
  setPage: (next: number) => void;
  query: {
    readonly data: { readonly items: readonly Item[]; readonly total: number } | undefined;
    readonly error: Error | null;
    readonly refetch: () => unknown;
  };
  renderRow: (item: Item) => ReactNode;
}) => {
  const { data, error, refetch } = query;
  if (data === undefined) {
    return (
      <TablePanel title={title}>
        {error ? <QueryErrorState error={error} onRetry={refetch} /> : null}
      </TablePanel>
    );
  }
  const { items, total } = data;
  return (
    <TablePanel
      title={title}
      pagination={
        total > 0
          ? {
              pageItems: items,
              totalCount: total,
              entity: pluralize(total, noun),
              ...computePagination(total, page),
              setPage,
            }
          : undefined
      }
    >
      {total === 0 ? (
        <p className="text-kumo-subtle m-0 px-4 py-3 text-sm">No {noun}s carry this fingerprint.</p>
      ) : (
        items.map(renderRow)
      )}
    </TablePanel>
  );
};

const FingerprintBuildsPanel = ({ orgId, projectId, projectSlug, hash }: FingerprintScope) => {
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...buildsQueryOptions(orgId, projectId, panelFilters(hash, page)),
    placeholderData: keepPreviousData,
  });
  const existingPage = pageInRange(page, query);
  if (existingPage !== page) {
    setPage(existingPage);
  }
  return (
    <FingerprintPanel
      title={<PanelTitle icon={<PackageIcon weight="bold" />} label="Builds" />}
      noun="build"
      page={page}
      setPage={setPage}
      query={query}
      renderRow={(build) => (
        <Link
          key={build.id}
          to="/projects/$projectSlug/builds/$buildId"
          params={{ projectSlug, buildId: build.id }}
          className={ROW_CLASS}
        >
          <RowBody
            name={build.message ?? build.profile}
            createdAt={build.createdAt}
            facts={
              <>
                <PlatformIndicator platform={build.platform} className="gap-1" />
                <DistributionIndicator distribution={build.distribution} className="gap-1" />
                {build.runtimeVersion ? (
                  <span className="font-mono">v{build.runtimeVersion}</span>
                ) : null}
                <span>{build.profile}</span>
              </>
            }
          />
        </Link>
      )}
    />
  );
};

const FingerprintUpdatesPanel = ({ orgId, projectId, projectSlug, hash }: FingerprintScope) => {
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...updatesQueryOptions(orgId, projectId, panelFilters(hash, page)),
    placeholderData: keepPreviousData,
  });
  const existingPage = pageInRange(page, query);
  if (existingPage !== page) {
    setPage(existingPage);
  }
  return (
    <FingerprintPanel
      title={<PanelTitle icon={<CloudArrowUpIcon weight="bold" />} label="Updates" />}
      noun="update"
      page={page}
      setPage={setPage}
      query={query}
      renderRow={(update) => (
        <Link
          key={update.id}
          to="/projects/$projectSlug/updates/$updateId"
          params={{ projectSlug, updateId: update.id }}
          className={ROW_CLASS}
        >
          <RowBody
            name={update.message || `Update ${update.groupId.slice(0, 8)}`}
            createdAt={update.createdAt}
            facts={
              <>
                <PlatformIndicator platform={update.platform} className="gap-1" />
                <span className="font-mono">v{update.runtimeVersion}</span>
                {update.isRollback ? <Badge variant="error">Rollback</Badge> : null}
              </>
            }
          />
        </Link>
      )}
    />
  );
};

export const FingerprintContent = ({ orgId, projectId, projectSlug, hash }: FingerprintScope) => {
  // The panels' first pages, read here so both load at once and an unknown
  // fingerprint can say so in one place.
  const [{ data: builds }, { data: updates }] = useSuspenseQueries({
    queries: [
      buildsQueryOptions(orgId, projectId, panelFilters(hash, 1)),
      updatesQueryOptions(orgId, projectId, panelFilters(hash, 1)),
    ],
  });

  return (
    <div className="flex w-full flex-col gap-4">
      <DetailHeader
        title="Fingerprint"
        // The hash used to be printed twice — once here and once as a code block
        // in a card titled with the page's own title. This is the copy of it that
        // was already next to the name it belongs to.
        //
        // The two counts that used to follow it are gone as well: each panel below
        // ends in its own count, or says in words that it has nothing, so "1 build
        // 0 updates" was the page reading its own contents out in advance.
        meta={<CopyableId value={hash} label="Fingerprint" length={16} />}
      />
      {builds.total === 0 && updates.total === 0 ? (
        <Empty
          icon={<PackageIcon className="text-kumo-inactive size-10" />}
          title="No builds or updates yet"
          description="Nothing in this project has been published with this fingerprint yet."
        />
      ) : (
        <>
          <FingerprintBuildsPanel
            orgId={orgId}
            projectId={projectId}
            projectSlug={projectSlug}
            hash={hash}
          />
          <FingerprintUpdatesPanel
            orgId={orgId}
            projectId={projectId}
            projectSlug={projectSlug}
            hash={hash}
          />
        </>
      )}
    </div>
  );
};
