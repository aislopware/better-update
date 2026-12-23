import { createUpdate } from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@better-update/ui/components/dialog";
import { toast } from "@better-update/ui/components/toast";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";

import type { Update } from "@better-update/api";

import { PlatformBadge } from "../../../../../components/attribute-badges";
import { useApiMutation } from "../../../../../lib/use-api-mutation";
import { invalidateUpdates } from "./-update-helpers";

interface RollbackToEmbeddedDialogProps {
  readonly update: Update;
  readonly branchName: string;
  readonly orgId: string;
  readonly projectId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export const RollbackToEmbeddedDialog = ({
  update,
  branchName,
  orgId,
  projectId,
  open,
  onOpenChange,
}: RollbackToEmbeddedDialogProps) => {
  const queryClient = useQueryClient();
  const rollbackMutation = useApiMutation({
    mutationFn: async () =>
      createUpdate({
        // The branch may have been renamed, or be served by a channel of another
        // name: its name could then create a new branch no device is on. The name
        // goes along for a server that does not know `branchId`.
        branchId: update.branchId,
        branch: branchName,
        // Target by id, never by the route's slug: slug is a display handle that
        // can be re-pointed, and the id is what every other call on this page uses.
        projectId,
        runtimeVersion: update.runtimeVersion,
        platform: update.platform,
        message: "Rollback to embedded",
        groupId: crypto.randomUUID(),
        metadata: {},
        assets: [],
        // No directiveBody: the server then dates the rollback itself, after the
        // live update even when that one came from a machine with a fast clock.
        isRollback: true,
      }),
    onSuccess: async () => {
      toast.success("Rollback directive created");
      await invalidateUpdates(queryClient, orgId, projectId);
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rollback to embedded</DialogTitle>
          <DialogDescription>
            Publish a rollback directive so matching devices return to the update embedded in the
            app binary.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Target</span>
            <div className="flex items-center gap-2 text-sm">
              <span>{branchName}</span>
              <PlatformBadge platform={update.platform} />
              <span className="text-kumo-subtle">v{update.runtimeVersion}</span>
            </div>
          </div>
          <p className="text-kumo-subtle text-sm">
            This creates a new rollback directive entry on the branch. No assets will be uploaded.
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="primary"
            onClick={() => {
              rollbackMutation.mutate();
            }}
            disabled={rollbackMutation.isPending}
            loading={rollbackMutation.isPending}
            icon={<ArrowCounterClockwiseIcon weight="bold" />}
          >
            Create rollback
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
