import { DropdownMenu } from "@better-update/ui/components/dropdown";
import { DeviceMobileIcon, DownloadSimpleIcon, TrashIcon } from "@phosphor-icons/react";

import type { BuildWithArtifact } from "@better-update/api";

import { DeleteBuildDialog } from "../-delete-build-dialog";
import { InstallLinkDialog } from "../-install-link-dialog";
import { RowActionsMenu, rowName, useRowDialog } from "../../../../../../lib/data-table";

/**
 * Row actions for the builds list, in the same ⋮ menu every other list uses.
 * Bare icon buttons used to sit in the row, but install and download only exist
 * once a build has an artifact — so the delete button slid sideways from row to
 * row depending on whether the build had finished. A menu has one anchor
 * whatever it holds, and the items that do not apply simply are not offered.
 */
export const BuildRowActions = ({
  build,
  orgId,
  projectId,
}: {
  build: BuildWithArtifact;
  orgId: string;
  projectId: string;
}) => {
  const openDialog = useRowDialog();

  return (
    <RowActionsMenu label={`Actions for ${rowName(build.message, build.id)}`}>
      {build.artifact ? (
        <>
          <DropdownMenu.Item
            icon={DeviceMobileIcon}
            onClick={() => {
              openDialog(`install:${build.id}`, ({ open, onOpenChange }) => (
                <InstallLinkDialog build={build} open={open} onOpenChange={onOpenChange} />
              ));
            }}
          >
            Install link
          </DropdownMenu.Item>
          {/* A real anchor, so the browser downloads it rather than the app
                routing to it. */}
          <DropdownMenu.LinkItem
            icon={DownloadSimpleIcon}
            href={`/api/builds/${build.id}/artifact`}
          >
            Download artifact
          </DropdownMenu.LinkItem>
        </>
      ) : null}
      <DropdownMenu.Item
        variant="danger"
        icon={TrashIcon}
        onClick={() => {
          openDialog(`delete:${build.id}`, ({ open, onOpenChange }) => (
            <DeleteBuildDialog
              build={build}
              orgId={orgId}
              projectId={projectId}
              open={open}
              onOpenChange={onOpenChange}
            />
          ));
        }}
      >
        Delete build
      </DropdownMenu.Item>
    </RowActionsMenu>
  );
};
