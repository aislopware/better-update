import { Badge } from "@better-update/ui/components/badge";
import { Empty } from "@better-update/ui/components/empty";
import { GitBranchIcon } from "@phosphor-icons/react";

import type { BranchItem } from "@better-update/api-client/react";

import { RelativeTime } from "../../../../../../lib/relative-time";
import { BranchRowActions } from "./-branch-row-actions";

import type { DataTableColumnDef } from "../../../../../../lib/data-table";

export const BranchesEmptyState = () => (
  <Empty
    icon={<GitBranchIcon className="text-kumo-inactive size-10" />}
    title="No branches yet"
    description="Create your first branch to start managing deployments."
  />
);

/**
 * A branch is only reachable through a channel, so the channels that serve it
 * belong under its name — the row used to leave that half of the table blank
 * and left the reader to open every branch to find out which ones were live.
 */
const BranchNameCell = ({ branch }: { branch: BranchItem }) => (
  <div className="flex min-w-0 flex-col gap-0.5">
    <div className="flex min-w-0 items-center gap-2 font-medium">
      <GitBranchIcon weight="bold" className="text-kumo-subtle size-4 shrink-0" />
      <span className="truncate">{branch.name}</span>
      {branch.isBuiltin ? (
        <Badge variant="outline" className="text-kumo-subtle">
          Built-in
        </Badge>
      ) : null}
    </div>
    <span className="text-kumo-subtle truncate pl-6 text-xs">
      {branch.channelNames.length > 0
        ? `Served by ${branch.channelNames.join(", ")}`
        : "No channel points here"}
    </span>
  </div>
);

export const buildBranchColumns = (
  orgId: string,
  projectId: string,
): readonly DataTableColumnDef<BranchItem>[] => [
  {
    id: "name",
    accessorKey: "name",
    header: "Branch",
    cell: ({ row }) => <BranchNameCell branch={row.original} />,
    enableSorting: true,
    meta: { primary: true },
  },
  {
    id: "updateCount",
    accessorKey: "updateCount",
    header: "Updates",
    cell: ({ row }) => <span className="tabular-nums">{row.original.updateCount}</span>,
    enableSorting: true,
    meta: { align: "right" },
  },
  {
    id: "latestUpdateAt",
    header: "Last publish",
    // What a branch is doing now, which its creation date never said: a branch
    // with updates but none in months is the one worth looking at.
    cell: ({ row }) =>
      row.original.latestUpdateAt === null ? (
        <span className="text-kumo-subtle">Never</span>
      ) : (
        <RelativeTime value={row.original.latestUpdateAt} />
      ),
    enableSorting: false,
    meta: { align: "right", muted: true },
  },
  {
    id: "createdAt",
    accessorKey: "createdAt",
    header: "Created",
    cell: ({ row }) => <RelativeTime value={row.original.createdAt} />,
    enableSorting: true,
    meta: { align: "right", muted: true },
  },
  {
    id: "actions",
    header: "",
    cell: ({ row }) => (
      <BranchRowActions branch={row.original} orgId={orgId} projectId={projectId} />
    ),
    enableSorting: false,
    meta: { align: "right", stopRowClick: true },
  },
];
