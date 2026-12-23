import { addProjectMember, invalidateProjectMemberships } from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@better-update/ui/components/dialog";
import { FieldGroup } from "@better-update/ui/components/field-layout";
import { Select } from "@better-update/ui/components/select";
import { toast } from "@better-update/ui/components/toast";
import { UserPlusIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { ProjectMemberItem, ProjectMemberRoleValue } from "@better-update/api-client/react";

import { QueryErrorState } from "../../../../../components/query-error-state";
import { onPicked } from "../../../../../lib/form-utils";
import { useApiMutation } from "../../../../../lib/use-api-mutation";
import { useFormDialog } from "../../../../../lib/use-form-dialog";
import { membersQueryOptions } from "../../../../../queries/org";

const PROJECT_ROLE_LABELS: Record<ProjectMemberRoleValue, string> = {
  maintainer: "Maintainer",
  developer: "Developer",
  reporter: "Reporter",
};

// Role hints mirror the GitLab ladder semantics (GITLAB-RBAC-SPEC §1).
const PROJECT_ROLE_HINTS: Record<ProjectMemberRoleValue, string> = {
  maintainer: "Full project control, incl. protected environments and member management.",
  developer: "Daily work — publish, build, submit — on non-protected environments.",
  reporter: "Read and download everything; no writes.",
};

interface PrincipalOption {
  id: string;
  label: string;
}

const AddMemberForm = ({
  orgId,
  projectId,
  principals,
  onSuccess,
}: {
  orgId: string;
  projectId: string;
  principals: readonly PrincipalOption[];
  onSuccess: () => void;
}) => {
  const queryClient = useQueryClient();
  const [principalId, setPrincipalId] = useState<string | null>(null);
  const [role, setRole] = useState<ProjectMemberRoleValue>("developer");

  const principalItems: Record<string, string> = Object.fromEntries(
    principals.map((principal) => [principal.id, principal.label]),
  );
  const selected = principals.find((principal) => principal.id === principalId);

  const addMutation = useApiMutation({
    mutationFn: async (input: { principalId: string; role: ProjectMemberRoleValue }) =>
      addProjectMember(projectId, { principalType: "member", ...input }),
    onSuccess: async () => {
      toast.success("Member added to project");
      await invalidateProjectMemberships(queryClient, orgId);
      onSuccess();
    },
  });

  return (
    <>
      <FieldGroup>
        <Select
          label="Member"
          placeholder="Select a member"
          className="w-full"
          items={principalItems}
          value={principalId}
          onValueChange={onPicked(setPrincipalId)}
        />

        <Select
          label="Role"
          className="w-full"
          items={PROJECT_ROLE_LABELS}
          value={role}
          onValueChange={onPicked(setRole)}
        />

        <p className="text-kumo-subtle text-xs">{PROJECT_ROLE_HINTS[role]}</p>
      </FieldGroup>

      <DialogFooter>
        <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
        <Button
          variant="primary"
          disabled={selected === undefined || addMutation.isPending}
          onClick={() => {
            if (selected !== undefined) {
              addMutation.mutate({ principalId: selected.id, role });
            }
          }}
          loading={addMutation.isPending}
          icon={<UserPlusIcon weight="bold" />}
        >
          Add to project
        </Button>
      </DialogFooter>
    </>
  );
};

export const AddProjectMemberDialog = ({
  orgId,
  projectId,
  existingMembers,
}: {
  orgId: string;
  projectId: string;
  existingMembers: readonly ProjectMemberItem[];
}) => {
  const [open, setOpen] = useState(false);
  const { formKey, closeAfterSubmit, handleOpenChangeComplete } = useFormDialog(setOpen);

  const {
    data: orgMembers = [],
    error,
    isLoadingError,
    refetch,
  } = useQuery(membersQueryOptions(orgId));

  const taken = new Set(existingMembers.map((member) => member.principalId));
  // Org owners/admins are implicit maintainers on every project
  // (GITLAB-RBAC-SPEC §1) — a project_member row for them would be inert,
  // so only baseline members are offered.
  const principals: PrincipalOption[] = orgMembers
    .filter((member) => member.role !== "owner" && member.role !== "admin")
    .map((member) => ({
      id: member.id,
      label: `${member.user.name} (${member.user.email})`,
    }))
    .filter((option) => !taken.has(option.id));

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={handleOpenChangeComplete}>
      <DialogTrigger render={<Button variant="primary" icon={<UserPlusIcon weight="bold" />} />}>
        Add member
      </DialogTrigger>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Add a project member</DialogTitle>
          <DialogDescription>
            Grant an organization member a role on this project.
          </DialogDescription>
        </DialogHeader>
        {isLoadingError ? (
          <QueryErrorState error={error} onRetry={refetch} />
        ) : (
          <AddMemberForm
            key={formKey}
            orgId={orgId}
            projectId={projectId}
            principals={principals}
            onSuccess={closeAfterSubmit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
