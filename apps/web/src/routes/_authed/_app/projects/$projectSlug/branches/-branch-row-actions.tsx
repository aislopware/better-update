import { DropdownMenu } from "@better-update/ui/components/dropdown";
import { PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";

import type { BranchItem } from "@better-update/api-client/react";

import { DeleteBranchDialog } from "../-delete-branch-dialog";
import { RenameBranchDialog } from "../-rename-branch-dialog";
import { RowActionsMenu, useRowDialog } from "../../../../../../lib/data-table";

/**
 * Row actions for the branches list, in the same ⋮ menu every other list uses.
 *
 * Built-in branches are part of the project's shape rather than something
 * someone added, so they neither rename nor delete and get no menu at all —
 * the column keeps its width from the rows that do have one.
 */
export const BranchRowActions = ({
  branch,
  orgId,
  projectId,
}: {
  branch: BranchItem;
  orgId: string;
  projectId: string;
}) => {
  const openDialog = useRowDialog();

  if (branch.isBuiltin) {
    return null;
  }

  return (
    <RowActionsMenu label={`Actions for ${branch.name}`}>
      <DropdownMenu.Item
        icon={PencilSimpleIcon}
        onClick={() => {
          openDialog(`rename:${branch.id}`, ({ open, onOpenChange }) => (
            <RenameBranchDialog
              branch={branch}
              orgId={orgId}
              projectId={projectId}
              open={open}
              onOpenChange={onOpenChange}
            />
          ));
        }}
      >
        Rename branch
      </DropdownMenu.Item>
      <DropdownMenu.Item
        variant="danger"
        icon={TrashIcon}
        onClick={() => {
          openDialog(`delete:${branch.id}`, ({ open, onOpenChange }) => (
            <DeleteBranchDialog
              branch={branch}
              orgId={orgId}
              projectId={projectId}
              open={open}
              onOpenChange={onOpenChange}
            />
          ));
        }}
      >
        Delete branch
      </DropdownMenu.Item>
    </RowActionsMenu>
  );
};
