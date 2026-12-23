import { projectRobotAccountsQueryKey, updateRobotAccount } from "@better-update/api-client/react";
import { toast } from "@better-update/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { RobotAccountRoleValue } from "@better-update/api-client/react";

import { useApiMutation } from "../../../../../lib/use-api-mutation";

/** The robot a pending edit dialog targets (current values seed the form). */
export interface EditTarget {
  id: string;
  name: string;
  role: RobotAccountRoleValue;
}

/** The changed-fields-only PATCH body the edit dialog submits. */
export interface RobotAccountChanges {
  name?: string;
  role?: RobotAccountRoleValue;
}

// The one robot mutation the dashboard CAN do (no key material involved):
// rename + role change via the maintainer-gated PATCH /api/robot-accounts/:id.
// Create, rotate, and revoke stay CLI-only — they mint or retire the age keypair.
export const useProjectRobotsHandlers = (projectId: string) => {
  const queryClient = useQueryClient();
  // `target` survives the close animation (cleared in
  // onOpenChangeComplete) so the dialog never loses its content mid-close.
  const [dialog, setDialog] = useState<{ target: EditTarget | null; open: boolean }>({
    target: null,
    open: false,
  });

  const edit = useApiMutation({
    mutationFn: async (input: { target: EditTarget; changes: RobotAccountChanges }) =>
      updateRobotAccount(input.target.id, input.changes),
    onSuccess: async (_result, { target }) => {
      // Each opening has a target object of its own, so a late answer leaves a
      // dialog opened since then alone.
      setDialog((prev) => (prev.target === target ? { ...prev, open: false } : prev));
      toast.success("Robot account updated");
      await queryClient.invalidateQueries({ queryKey: projectRobotAccountsQueryKey(projectId) });
    },
  });

  const { mutate: editMutate } = edit;

  const handleEditRequest = (target: EditTarget) => {
    setDialog({ target, open: true });
  };

  const handleEditSubmit = (changes: RobotAccountChanges) => {
    if (dialog.target) {
      editMutate({ target: dialog.target, changes });
    }
  };

  return {
    editTarget: dialog.target,
    editOpen: dialog.open,
    handleEditOpenChange: (open: boolean) => {
      setDialog((prev) => ({ ...prev, open }));
    },
    handleEditClosed: () => {
      setDialog({ target: null, open: false });
    },
    handleEditRequest,
    handleEditSubmit,
    isEditing: edit.isPending,
  };
};
