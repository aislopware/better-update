import { DropdownMenu } from "@better-update/ui/components/dropdown";
import { EyeIcon, PencilSimpleIcon, TagIcon, TrashIcon } from "@phosphor-icons/react";

import type { EnvVar } from "@better-update/api";

import { RowActionsMenu, useRowDialog } from "../../../../lib/data-table";
import { EnvVarDeleteDialog } from "./-env-var-delete-dialog";
import { EnvVarDetailsDialog } from "./-env-var-details-dialog";
import { EnvVarEditDialog } from "./-env-var-edit-dialog";
import { EnvVarRevealDialog } from "./-env-var-reveal-dialog";

import type { UnlockedEnvVault } from "../../../../lib/env-vault/use-env-vault";

/**
 * Per-row actions for the env-vars table. "Edit details" (label/description) is
 * always available — it edits non-secret documentation, so it needs no vault. The
 * value actions (reveal / edit value / delete) touch the encrypted value and only
 * appear when the env vault is unlocked (`vault` present).
 */
export const EnvVarRowActions = ({
  envVar,
  orgId,
  vault,
  invalidate,
}: {
  envVar: EnvVar;
  orgId: string;
  vault: UnlockedEnvVault | null;
  invalidate: () => Promise<void>;
}) => {
  const openDialog = useRowDialog();

  return (
    <RowActionsMenu label={`Actions for ${envVar.key}`}>
      <DropdownMenu.Item
        onClick={() => {
          openDialog(`details:${envVar.id}`, ({ open, onOpenChange }) => (
            <EnvVarDetailsDialog
              envVar={envVar}
              invalidate={invalidate}
              open={open}
              onOpenChange={onOpenChange}
            />
          ));
        }}
        icon={TagIcon}
      >
        Edit details
      </DropdownMenu.Item>
      {vault ? (
        <>
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            onClick={() => {
              openDialog(`reveal:${envVar.id}`, ({ open, onOpenChange }) => (
                <EnvVarRevealDialog
                  envVar={envVar}
                  orgId={orgId}
                  vault={vault}
                  open={open}
                  onOpenChange={onOpenChange}
                />
              ));
            }}
            icon={EyeIcon}
          >
            Reveal value
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onClick={() => {
              openDialog(`edit:${envVar.id}`, ({ open, onOpenChange }) => (
                <EnvVarEditDialog
                  envVar={envVar}
                  orgId={orgId}
                  vault={vault}
                  invalidate={invalidate}
                  open={open}
                  onOpenChange={onOpenChange}
                />
              ));
            }}
            icon={PencilSimpleIcon}
          >
            Edit value
          </DropdownMenu.Item>
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            variant="danger"
            onClick={() => {
              openDialog(`delete:${envVar.id}`, ({ open, onOpenChange }) => (
                <EnvVarDeleteDialog
                  envVar={envVar}
                  invalidate={invalidate}
                  open={open}
                  onOpenChange={onOpenChange}
                />
              ));
            }}
            icon={TrashIcon}
          >
            Delete
          </DropdownMenu.Item>
        </>
      ) : null}
    </RowActionsMenu>
  );
};
