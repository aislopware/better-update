import { branchesQueryKey, createBranch } from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@better-update/ui/components/dialog";
import { toast } from "@better-update/ui/components/toast";
import { PlusIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { safeSubmit, useApiMutation } from "../../../../../lib/use-api-mutation";
import { useFormDialog } from "../../../../../lib/use-form-dialog";
import { BranchNameForm } from "./-branch-name-form";

export const CreateBranchDialog = ({ orgId, projectId }: { orgId: string; projectId: string }) => {
  const [open, setOpen] = useState(false);
  const { formKey, closeAfterSubmit, handleOpenChangeComplete } = useFormDialog(setOpen);
  const queryClient = useQueryClient();
  const createBranchMutation = useApiMutation({
    mutationFn: async (name: string) => createBranch({ projectId, name }),
    onSuccess: async () => {
      toast.success("Branch created");
      await queryClient.invalidateQueries({
        queryKey: branchesQueryKey(orgId, projectId),
      });
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={handleOpenChangeComplete}>
      <DialogTrigger render={<Button variant="primary" icon={<PlusIcon weight="bold" />} />}>
        Create branch
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create a branch</DialogTitle>
          <DialogDescription>Create a new branch within this project.</DialogDescription>
        </DialogHeader>
        <BranchNameForm
          key={formKey}
          defaultName=""
          submitLabel="Create branch"
          submitIcon={PlusIcon}
          onSubmit={async (name) =>
            safeSubmit(createBranchMutation.mutateAsync(name, { onSuccess: closeAfterSubmit }))
          }
        />
      </DialogContent>
    </Dialog>
  );
};
