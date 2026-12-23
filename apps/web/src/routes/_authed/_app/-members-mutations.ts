import {
  cancelInvitation as cancelInvitationRequest,
  invalidateProjectMemberships,
  removeMember as removeMemberRequest,
  updateMemberRole as updateMemberRoleRequest,
} from "@better-update/api-client/react";
import { toast } from "@better-update/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useApiMutation } from "../../../lib/use-api-mutation";
import { invitationsQueryOptions, membersQueryOptions } from "../../../queries/org";

import type { ManageProjectsTarget } from "./-member-projects-cell";
import type { EditableOrgRole } from "./-members-table";

const useMembersMutations = (orgId: string, onMemberRemoved: (memberId: string) => void) => {
  const queryClient = useQueryClient();

  // Removal goes through the IAM-gated DELETE /api/members/:id endpoint
  // (member:delete; last-owner guard server-side), not better-auth's
  // organization.removeMember.
  const removeMember = useApiMutation({
    mutationFn: async (memberId: string) => removeMemberRequest(memberId),
    onSuccess: async (_result, memberId) => {
      onMemberRemoved(memberId);
      toast.success("Member removed");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: membersQueryOptions(orgId).queryKey }),
        invalidateProjectMemberships(queryClient, orgId),
      ]);
    },
  });

  // Org role change (GITLAB-RBAC-SPEC §2): admin ⇄ member via the IAM-gated
  // PATCH /api/members/:id. Granting/revoking admin is owner-only server-side;
  // the UI only offers the select to owners.
  const updateMemberRole = useApiMutation({
    mutationFn: async (input: { memberId: string; role: EditableOrgRole }) =>
      updateMemberRoleRequest(input.memberId, input.role),
    onSuccess: async () => {
      toast.success("Role updated");
      await queryClient.invalidateQueries({ queryKey: membersQueryOptions(orgId).queryKey });
    },
  });

  const cancelInvitation = useApiMutation({
    mutationFn: async (invitationId: string) => cancelInvitationRequest(invitationId),
    onSuccess: async () => {
      toast.success("Invitation canceled");
      await queryClient.invalidateQueries({ queryKey: invitationsQueryOptions(orgId).queryKey });
    },
  });

  return { removeMember, updateMemberRole, cancelInvitation };
};

export const useMembersHandlers = (orgId: string) => {
  const [removeMemberId, setRemoveMemberId] = useState<string | null>(null);

  // Manage-projects dialog (page-level, RemoveDialog-style): `open` drives the
  // animation; `target` stays set until the close animation completes so the
  // dialog body never empties mid-animation.
  const [manageProjectsTarget, setManageProjectsTarget] = useState<ManageProjectsTarget | null>(
    null,
  );
  const [manageProjectsOpen, setManageProjectsOpen] = useState(false);

  const openManageProjects = (target: ManageProjectsTarget) => {
    setManageProjectsTarget(target);
    setManageProjectsOpen(true);
  };
  const closeManageProjects = () => {
    setManageProjectsOpen(false);
  };
  const clearManageProjects = () => {
    setManageProjectsTarget(null);
  };

  const handleMemberRemoved = (memberId: string) => {
    // By now the question on screen may be about another member.
    setRemoveMemberId((prev) => (prev === memberId ? null : prev));
  };

  const { removeMember, updateMemberRole, cancelInvitation } = useMembersMutations(
    orgId,
    handleMemberRemoved,
  );

  const { mutate: removeMemberMutate } = removeMember;
  const { mutate: updateMemberRoleMutate } = updateMemberRole;
  const { mutate: cancelInvitationMutate } = cancelInvitation;

  const handleRemove = () => {
    if (removeMemberId) {
      removeMemberMutate(removeMemberId);
    }
  };

  const handleRoleChange = (memberId: string, role: EditableOrgRole) => {
    updateMemberRoleMutate({ memberId, role });
  };

  const handleCancelInvitation = (invitationId: string) => {
    cancelInvitationMutate(invitationId);
  };

  const memberPendingId = removeMember.isPending ? removeMember.variables : undefined;
  const rolePendingId = updateMemberRole.isPending
    ? updateMemberRole.variables.memberId
    : undefined;
  const invitationPendingId = cancelInvitation.isPending ? cancelInvitation.variables : undefined;

  return {
    removeMemberId,
    setRemoveMemberId,
    handleRemove,
    handleRoleChange,
    handleCancelInvitation,
    memberPendingId,
    rolePendingId,
    invitationPendingId,
    isRemoving: removeMember.isPending,
    manageProjectsTarget,
    manageProjectsOpen,
    openManageProjects,
    closeManageProjects,
    clearManageProjects,
  };
};
