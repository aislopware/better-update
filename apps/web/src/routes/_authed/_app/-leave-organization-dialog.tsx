import { removeMember } from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@better-update/ui/components/dialog";
import { toast } from "@better-update/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import { openRemainingOrganization } from "../../../lib/active-organization";
import { useApiMutation } from "../../../lib/use-api-mutation";

/** Confirms that the viewer gives up their own membership; closed while `memberId` is null. */
export const LeaveOrganizationDialog = ({
  organizationName,
  memberId,
  onClose,
}: {
  organizationName: string;
  memberId: string | null;
  onClose: () => void;
}) => {
  const router = useRouter();
  const queryClient = useQueryClient();

  const leave = useApiMutation({
    mutationFn: async (id: string) => removeMember(id),
    onSuccess: async () => {
      toast.success(`You left ${organizationName}`);
      await openRemainingOrganization(queryClient, router);
      onClose();
    },
  });

  return (
    <Dialog
      role="alertdialog"
      open={memberId !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader showCloseButton={false}>
          <DialogTitle>Leave {organizationName}?</DialogTitle>
          <DialogDescription>
            You lose access immediately and need a new invitation to come back. If you have vault
            access, credential downloads may stop for everyone until an admin rotates the vault.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
          <Button
            variant="destructive"
            loading={leave.isPending}
            onClick={() => {
              if (memberId !== null) {
                leave.mutate(memberId);
              }
            }}
          >
            Leave organization
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
