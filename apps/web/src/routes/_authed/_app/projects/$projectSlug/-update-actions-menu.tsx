import { channelsQueryOptions, deleteUpdateGroup } from "@better-update/api-client/react";
import { DropdownMenu } from "@better-update/ui/components/dropdown";
import {
  ArrowCounterClockwiseIcon,
  ArrowsClockwiseIcon,
  EyeIcon,
  RocketIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { Update } from "@better-update/api";

import { RowActionsMenu, rowName, useRowDialog } from "../../../../../lib/data-table";
import { DROPDOWN_FETCH_LIMIT } from "../../../../../queries/constants";
import { ConfirmDeleteDialog } from "./-confirm-delete-dialog";
import { PreviewUpdateDialog } from "./-preview-update-dialog";
import { PromoteUpdateDialog } from "./-promote-update-dialog";
import { RepublishUpdateDialog } from "./-republish-update-dialog";
import { RollbackToEmbeddedDialog } from "./-rollback-to-embedded-dialog";
import { invalidateUpdates } from "./-update-helpers";

interface UpdateActionsMenuProps {
  readonly update: Update;
  readonly branchName: string | undefined;
  readonly slug: string;
  readonly orgId: string;
  readonly projectId: string;
  /** Detail pages navigate away after the group is deleted; lists just refetch. */
  readonly onDeleted?: () => Promise<void>;
}

/**
 * "No target channels" is only knowable when the default channels page holds
 * the WHOLE project (total fits the page). On bigger projects — or while the
 * page is still loading — keep Promote enabled and let the dialog's
 * server-searched picker be the source of truth.
 */
const usePromoteTargetsExist = (orgId: string, projectId: string, updateBranchId: string) => {
  // Same cache entry as every other default-page consumer (one fetch per page
  // of rows, deduped by React Query).
  const { data } = useQuery(
    channelsQueryOptions(orgId, projectId, { limit: DROPDOWN_FETCH_LIMIT }),
  );
  if (!data) {
    return true;
  }
  const eligibleOnPage = data.items.some((channel) => channel.branchId !== updateBranchId);
  return eligibleOnPage || data.total > data.items.length;
};

const computeFollowupBlockReason = (update: Update): string | undefined => {
  if (update.isRollback) {
    return "Cannot create a follow-up update from a rollback";
  }
  if (update.signature !== null) {
    return "Cannot create a follow-up update from a signed update";
  }
  return undefined;
};

/**
 * A disabled item takes no pointer events, so the reason stands in the item
 * instead of a tooltip, where touch and screen readers get it too.
 */
const MenuItemText = ({ label, reason }: { label: string; reason: string | undefined }) => (
  <span className="flex max-w-64 flex-col">
    <span>{label}</span>
    {reason === undefined ? null : <span className="text-kumo-subtle text-xs">{reason}</span>}
  </span>
);

/** Row actions for the updates table, collapsed into a single ⋮ menu. */
export const UpdateActionsMenu = ({
  update,
  branchName,
  slug,
  orgId,
  projectId,
  onDeleted,
}: UpdateActionsMenuProps) => {
  const queryClient = useQueryClient();
  const openDialog = useRowDialog();

  const promoteTargetsExist = usePromoteTargetsExist(orgId, projectId, update.branchId);
  const followupBlockReason = computeFollowupBlockReason(update);
  const branchMissingReason = branchName === undefined ? "Branch info unavailable" : undefined;
  const noTargetsReason = promoteTargetsExist
    ? undefined
    : "No other channels available to promote this update to";
  const branchActionDisabled = followupBlockReason !== undefined || branchName === undefined;
  const promoteDisabled = followupBlockReason !== undefined || !promoteTargetsExist;

  const openBranchDialog = (
    kind: string,
    BranchDialog: typeof RepublishUpdateDialog | typeof RollbackToEmbeddedDialog,
  ) => {
    // The items that call this are disabled without a branch name.
    if (branchName === undefined) {
      return;
    }
    openDialog(`${kind}:${update.id}`, ({ open, onOpenChange }) => (
      <BranchDialog
        update={update}
        branchName={branchName}
        orgId={orgId}
        projectId={projectId}
        open={open}
        onOpenChange={onOpenChange}
      />
    ));
  };

  return (
    <RowActionsMenu
      // One publish makes a row per platform, each with the same message.
      label={`Actions for ${rowName(update.message, update.id)} (${update.platform === "ios" ? "iOS" : "Android"})`}
    >
      <DropdownMenu.Item
        onClick={() => {
          openDialog(`preview:${update.id}`, ({ open, onOpenChange }) => (
            <PreviewUpdateDialog
              update={update}
              branchName={branchName}
              projectSlug={slug}
              orgId={orgId}
              projectId={projectId}
              open={open}
              onOpenChange={onOpenChange}
            />
          ));
        }}
        icon={EyeIcon}
      >
        Preview on device
      </DropdownMenu.Item>
      <DropdownMenu.Group>
        {/* One reason blocks all three, so it is said once, over them. */}
        {followupBlockReason === undefined ? null : (
          <DropdownMenu.Label className="text-kumo-subtle max-w-64 text-xs font-normal">
            {followupBlockReason}
          </DropdownMenu.Label>
        )}
        <DropdownMenu.Item
          disabled={promoteDisabled}
          onClick={() => {
            openDialog(`promote:${update.id}`, ({ open, onOpenChange }) => (
              <PromoteUpdateDialog
                update={update}
                orgId={orgId}
                projectId={projectId}
                open={open}
                onOpenChange={onOpenChange}
              />
            ));
          }}
          icon={RocketIcon}
        >
          <MenuItemText
            label="Promote to channel"
            reason={followupBlockReason === undefined ? noTargetsReason : undefined}
          />
        </DropdownMenu.Item>
        <DropdownMenu.Item
          disabled={branchActionDisabled}
          onClick={() => {
            openBranchDialog("republish", RepublishUpdateDialog);
          }}
          icon={ArrowsClockwiseIcon}
        >
          <MenuItemText
            label="Republish on branch"
            reason={followupBlockReason === undefined ? branchMissingReason : undefined}
          />
        </DropdownMenu.Item>
        <DropdownMenu.Item
          disabled={branchActionDisabled}
          onClick={() => {
            openBranchDialog("rollback", RollbackToEmbeddedDialog);
          }}
          icon={ArrowCounterClockwiseIcon}
        >
          <MenuItemText
            label="Rollback to embedded"
            reason={followupBlockReason === undefined ? branchMissingReason : undefined}
          />
        </DropdownMenu.Item>
      </DropdownMenu.Group>
      <DropdownMenu.Separator />
      <DropdownMenu.Item
        variant="danger"
        onClick={() => {
          openDialog(`delete:${update.groupId}`, ({ open, onOpenChange }) => (
            <ConfirmDeleteDialog
              name={update.groupId.slice(0, 8)}
              title="Delete update group?"
              description={`This action cannot be undone. All platform variants of "${rowName(update.message, update.groupId)}" will be permanently deleted.`}
              onConfirm={async () => deleteUpdateGroup(update.groupId)}
              successMessage="Update group deleted"
              onSuccess={async () => {
                await onDeleted?.();
                await invalidateUpdates(queryClient, orgId, projectId);
              }}
              open={open}
              onOpenChange={onOpenChange}
            />
          ));
        }}
        icon={TrashIcon}
      >
        Delete update group
      </DropdownMenu.Item>
    </RowActionsMenu>
  );
};
