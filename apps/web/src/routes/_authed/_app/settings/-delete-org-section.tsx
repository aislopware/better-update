import { isRecord } from "@better-update/type-guards";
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
import { Input } from "@better-update/ui/components/input";
import { toast } from "@better-update/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { SettingCard } from "../../../../components/setting-card";
import { SignInAgainButton } from "../../../../components/sign-in-again-button";
import { openRemainingOrganization } from "../../../../lib/active-organization";
import { CopyChip } from "../../../../lib/copy-button";
import { useDeleteOrgMutation } from "../../../../lib/org-mutations";

// The card is titled "Delete organization" and the dialog behind this button
// asks the question in full — the button between them stays short.
const deleteOrgTrigger = <Button variant="destructive">Delete</Button>;

const DeleteOrgConfirmForm = ({
  slug,
  isPending,
  onConfirm,
}: {
  slug: string;
  isPending: boolean;
  onConfirm: () => void;
}) => {
  const [confirmText, setConfirmText] = useState("");
  return (
    <>
      <div className="flex flex-col gap-2">
        {/* The prompt is a sibling of the field, not its label: the slug is a
            button, and interactive content inside a label makes the click
            target ambiguous. */}
        <p className="flex flex-wrap items-center gap-1.5">
          Type <CopyChip value={slug} /> to confirm
        </p>
        <Input
          aria-label={`Type ${slug} to confirm deletion`}
          id="confirm-delete"
          value={confirmText}
          onChange={(event) => {
            setConfirmText(event.target.value);
          }}
          placeholder={slug}
          // A slug typed to authorise destruction must be the slug, not what the
          // browser guessed from a past form or corrected on the way in.
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      </div>
      <DialogFooter>
        <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
        <Button
          variant="destructive"
          disabled={confirmText !== slug || isPending}
          onClick={onConfirm}
          loading={isPending}
        >
          Delete permanently
        </Button>
      </DialogFooter>
    </>
  );
};

// Deleting everything asks for a sign-in from the last day, while a session
// lasts a week: past that no retry helps, only signing in again does.
const SignInAgain = () => (
  <>
    <p role="alert">You signed in more than a day ago. Sign in again to delete the organization.</p>
    <DialogFooter>
      <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
      <SignInAgainButton variant="primary" />
    </DialogFooter>
  </>
);

export const DeleteOrgSection = ({
  orgId,
  name,
  slug,
}: {
  orgId: string;
  name: string;
  slug: string;
}) => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [resetKey, setResetKey] = useState(0);

  const deleteOrgMutation = useDeleteOrgMutation({
    orgId,
    onSuccess: async () => {
      toast.success("Organization deleted");
      // Away from this page first: it would turn into the settings of whichever
      // organization comes next, with its own delete button in the same place.
      await openRemainingOrganization(queryClient, router);
    },
  });
  const needsSignIn =
    isRecord(deleteOrgMutation.error) && deleteOrgMutation.error["code"] === "SESSION_NOT_FRESH";

  return (
    <SettingCard
      destructive
      // Titled after what it does, like every other card on this page: the red
      // border and the red button were already carrying "danger", and the
      // heading was the only place that could say which thing was at stake.
      title="Delete organization"
      description="Its projects, builds, updates, credentials and robots go with it. This cannot be undone."
      footer={
        // `alertdialog`, as every other confirmation here: a click landing
        // outside must not throw away a half-typed slug and the intent behind it.
        <Dialog
          role="alertdialog"
          open={open}
          onOpenChange={setOpen}
          onOpenChangeComplete={(next) => {
            if (!next) {
              setResetKey((prev) => prev + 1);
              // Resetting a running deletion would forget it, and the reopened
              // dialog would offer to send it again.
              if (!deleteOrgMutation.isPending) {
                deleteOrgMutation.reset();
              }
            }
          }}
        >
          <DialogTrigger render={deleteOrgTrigger} />
          <DialogContent>
            <DialogHeader showCloseButton={false}>
              <DialogTitle>Delete {name}?</DialogTitle>
              <DialogDescription>
                This permanently deletes every project with its builds and updates, and all
                credentials and robots. CI robots stop working, and installed apps get no more
                updates. It cannot be undone.
              </DialogDescription>
            </DialogHeader>
            {needsSignIn ? (
              <SignInAgain />
            ) : (
              <DeleteOrgConfirmForm
                key={resetKey}
                slug={slug}
                isPending={deleteOrgMutation.isPending}
                onConfirm={() => {
                  deleteOrgMutation.mutate();
                }}
              />
            )}
          </DialogContent>
        </Dialog>
      }
    />
  );
};
