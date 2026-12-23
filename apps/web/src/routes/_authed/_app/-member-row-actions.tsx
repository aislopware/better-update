import { DropdownMenu } from "@better-update/ui/components/dropdown";
import { FolderIcon, SignOutIcon, UserMinusIcon } from "@phosphor-icons/react";

import { RowActionsMenu } from "../../../lib/data-table";

import type { ManageProjectsTarget } from "./-member-projects-cell";
import type { Row } from "./-members-row";

const InvitationActions = ({
  invitationId,
  email,
  isPending,
  onCancelInvitation,
}: {
  invitationId: string;
  email: string;
  isPending: boolean;
  onCancelInvitation: (invitationId: string) => void;
}) => (
  <RowActionsMenu label={`Actions for ${email}`} isPending={isPending}>
    <DropdownMenu.Item
      variant="danger"
      onClick={() => {
        onCancelInvitation(invitationId);
      }}
      icon={UserMinusIcon}
    >
      Cancel invitation
    </DropdownMenu.Item>
  </RowActionsMenu>
);

const ActiveMemberActions = ({
  row,
  isPending,
  showManageProjects,
  showRemove,
  onManageProjects,
  onRemove,
  onLeave,
}: {
  row: Row;
  isPending: boolean;
  showManageProjects: boolean;
  showRemove: boolean;
  onManageProjects: (target: ManageProjectsTarget) => void;
  onRemove: (memberId: string) => void;
  /** Set on the viewer's own row. */
  onLeave: ((memberId: string) => void) | undefined;
}) => (
  <RowActionsMenu label={`Actions for ${row.name}`} isPending={isPending}>
    <DropdownMenu.Group>
      {showManageProjects ? (
        <DropdownMenu.Item
          onClick={() => {
            onManageProjects({ id: row.id, name: row.name });
          }}
          icon={FolderIcon}
        >
          Manage projects
        </DropdownMenu.Item>
      ) : null}
      {showRemove ? (
        <DropdownMenu.Item
          variant="danger"
          onClick={() => {
            onRemove(row.id);
          }}
          icon={UserMinusIcon}
        >
          Remove member
        </DropdownMenu.Item>
      ) : null}
      {onLeave ? (
        <DropdownMenu.Item
          variant="danger"
          onClick={() => {
            onLeave(row.id);
          }}
          icon={SignOutIcon}
        >
          Leave organization
        </DropdownMenu.Item>
      ) : null}
    </DropdownMenu.Group>
  </RowActionsMenu>
);

export const MemberRowActions = ({
  row,
  currentUserId,
  canRemoveMembers,
  canRemoveAdmins,
  canManageProjects,
  canOwnerLeave,
  isPending,
  onRemove,
  onLeave,
  onCancelInvitation,
  onManageProjects,
}: {
  row: Row;
  currentUserId: string;
  canRemoveMembers: boolean;
  canRemoveAdmins: boolean;
  canManageProjects: boolean;
  /** Whether another owner would remain: the last one cannot leave. */
  canOwnerLeave: boolean;
  isPending: boolean;
  onRemove: (memberId: string) => void;
  onLeave?: ((memberId: string) => void) | undefined;
  onCancelInvitation: (invitationId: string) => void;
  onManageProjects: (target: ManageProjectsTarget) => void;
}) => {
  if (row.kind === "invitation") {
    return (
      <InvitationActions
        invitationId={row.id}
        email={row.email}
        isPending={isPending}
        onCancelInvitation={onCancelInvitation}
      />
    );
  }

  // Each action is gated on its OWN server-computed capability (member:delete for
  // Remove, member:update for Manage projects) so a partial-capability holder
  // never sees an action the server would 403. An owner's membership is never
  // managed here by anyone else.
  const isOwnerRow = row.role === "owner";
  const isSelf = row.userId === currentUserId;
  // The server lets an organization admin remove members, but not other admins.
  const showRemove =
    canRemoveMembers && !isSelf && !isOwnerRow && (canRemoveAdmins || row.role !== "admin");
  // Anyone but the last owner may leave, whatever they are allowed to do to others.
  const handleLeave = isSelf && (!isOwnerRow || canOwnerLeave) ? onLeave : undefined;
  // Admins are implicit maintainers everywhere, so there are no memberships of
  // theirs to choose — only a plain member's projects are editable.
  const showManageProjects = canManageProjects && row.role === "member";
  if (!showRemove && !showManageProjects && !handleLeave) {
    return null;
  }

  return (
    <ActiveMemberActions
      row={row}
      isPending={isPending}
      showManageProjects={showManageProjects}
      showRemove={showRemove}
      onManageProjects={onManageProjects}
      onRemove={onRemove}
      onLeave={handleLeave}
    />
  );
};
