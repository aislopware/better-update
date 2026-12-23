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
import { FingerprintIcon } from "@phosphor-icons/react";
import { sendSignal } from "@simplewebauthn/browser";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";

import { ConfirmDialog } from "../../../../components/confirm-dialog";
import { SignInAgainButton } from "../../../../components/sign-in-again-button";
import {
  authClient,
  isSessionNotFreshError,
  rejectOnAuthClientError,
} from "../../../../lib/auth-client";
import { VAULT_HOST, isVaultHost } from "../../../../lib/env-vault/host";
import { getFieldError, requiredStringSchema } from "../../../../lib/form-utils";
import { safeSubmit, useApiMutation } from "../../../../lib/use-api-mutation";
import { useFormDialog } from "../../../../lib/use-form-dialog";

import type { UserPasskey } from "../../../../queries/auth";

const NameField = ({
  value,
  error,
  onChange,
  onBlur,
}: {
  value: string;
  error: string;
  onChange: (value: string) => void;
  onBlur: () => void;
}) => (
  <Input
    label="Name"
    error={error}
    id="passkey-name"
    autoComplete="off"
    placeholder="e.g. MacBook Touch ID"
    value={value}
    onChange={(event) => {
      onChange(event.target.value);
    }}
    onBlur={onBlur}
  />
);

const nameValidator = {
  onBlur: ({ value }: { value: string }) =>
    requiredStringSchema.safeParse(value).success ? undefined : "A name is required",
};

const AddPasskeyForm = ({
  invalidate,
  onSuccess,
}: {
  invalidate: () => Promise<void>;
  onSuccess: () => void;
}) => {
  const addMutation = useApiMutation({
    mutationFn: async (input: { name: string }) =>
      rejectOnAuthClientError(
        authClient.passkey.addPasskey({ name: input.name }),
        "Could not add a passkey.",
      ),
    onSuccess: async () => {
      toast.success("Passkey added");
      await invalidate();
      onSuccess();
    },
  });

  const form = useForm({
    defaultValues: { name: "" },
    onSubmit: async ({ value }) => {
      await safeSubmit(addMutation.mutateAsync({ name: value.name }));
    },
  });

  if (isSessionNotFreshError(addMutation.error)) {
    return (
      <>
        <p role="alert">You signed in more than a day ago. Sign in again to add a passkey.</p>
        <DialogFooter>
          <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
          <SignInAgainButton variant="primary" />
        </DialogFooter>
      </>
    );
  }

  return (
    <form
      className="contents"
      onSubmit={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        await form.handleSubmit();
      }}
    >
      <div className="grid gap-4">
        <form.Field name="name" validators={nameValidator}>
          {(field) => (
            <NameField
              value={field.state.value}
              error={getFieldError(field)}
              onChange={field.handleChange}
              onBlur={field.handleBlur}
            />
          )}
        </form.Field>
      </div>
      <DialogFooter>
        <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
        <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
          {([canSubmit, isSubmitting]) => (
            <Button
              variant="primary"
              type="submit"
              disabled={!canSubmit || Boolean(isSubmitting)}
              loading={Boolean(isSubmitting)}
              icon={<FingerprintIcon weight="bold" />}
            >
              Add passkey
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
};

/**
 * Enroll a new WebAuthn passkey for the current user (the env-vault step-up
 * factor). Triggers the platform/security-key ceremony on submit, then stores it
 * under the given name. Uncontrolled trigger button; resets on close.
 */
export const AddPasskeyDialog = ({ invalidate }: { invalidate: () => Promise<void> }) => {
  const [open, setOpen] = useState(false);
  const { formKey, closeAfterSubmit, handleOpenChangeComplete } = useFormDialog(setOpen);

  // No vault origin configured (`BU_VAULT_HOST` empty) ⇒ the web vault is off
  // for this deployment, so there is nowhere a passkey ceremony could run and
  // nothing it would unlock. Offer no enrolment; the existing keys stay
  // listable, renamable and removable.
  if (VAULT_HOST.length === 0) {
    return null;
  }

  // A passkey ceremony is only valid on the origin that matches the rpID (the
  // vault host). On any other origin, send the user there to enroll — list,
  // rename, and remove still work here since they are plain API calls.
  if (!isVaultHost()) {
    return (
      <Button
        variant="secondary"
        icon={<FingerprintIcon weight="bold" />}
        onClick={() => {
          globalThis.location.assign(`https://${VAULT_HOST}/account/passkeys`);
        }}
      >
        Add passkey
      </Button>
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={handleOpenChangeComplete}>
      <DialogTrigger
        render={<Button variant="secondary" icon={<FingerprintIcon weight="bold" />} />}
      >
        Add passkey
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a passkey</DialogTitle>
          <DialogDescription>
            A passkey lets you verify with biometrics or a security key — used to unlock the
            environment-variable vault.
          </DialogDescription>
        </DialogHeader>
        <AddPasskeyForm key={formKey} invalidate={invalidate} onSuccess={closeAfterSubmit} />
      </DialogContent>
    </Dialog>
  );
};

const RenamePasskeyForm = ({
  passkey,
  invalidate,
  onSuccess,
}: {
  passkey: UserPasskey;
  invalidate: () => Promise<void>;
  onSuccess: () => void;
}) => {
  const renameMutation = useApiMutation({
    mutationFn: async (input: { name: string }) =>
      rejectOnAuthClientError(
        authClient.passkey.updatePasskey({ id: passkey.id, name: input.name }),
        "Could not rename the passkey.",
      ),
    onSuccess: async () => {
      toast.success("Passkey renamed");
      await invalidate();
      onSuccess();
    },
  });

  const form = useForm({
    // eslint-disable-next-line eslint-js/no-restricted-syntax -- controlled input requires string; an unnamed passkey starts blank
    defaultValues: { name: passkey.name ?? "" },
    onSubmit: async ({ value }) => {
      await safeSubmit(renameMutation.mutateAsync({ name: value.name }));
    },
  });

  return (
    <form
      className="contents"
      onSubmit={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        await form.handleSubmit();
      }}
    >
      <div className="grid gap-4">
        <form.Field name="name" validators={nameValidator}>
          {(field) => (
            <NameField
              value={field.state.value}
              error={getFieldError(field)}
              onChange={field.handleChange}
              onBlur={field.handleBlur}
            />
          )}
        </form.Field>
      </div>
      <DialogFooter>
        <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
        <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
          {([canSubmit, isSubmitting]) => (
            <Button
              variant="primary"
              type="submit"
              disabled={!canSubmit || Boolean(isSubmitting)}
              loading={Boolean(isSubmitting)}
            >
              Save name
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
};

/** Rename one passkey. Controlled by the row's action. */
export const RenamePasskeyDialog = ({
  passkey,
  invalidate,
  open,
  onOpenChange,
}: {
  passkey: UserPasskey;
  invalidate: () => Promise<void>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { formKey, closeAfterSubmit, handleOpenChangeComplete } = useFormDialog(onOpenChange);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={handleOpenChangeComplete}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename passkey</DialogTitle>
          <DialogDescription>Give this passkey a recognizable name.</DialogDescription>
        </DialogHeader>
        <RenamePasskeyForm
          key={formKey}
          passkey={passkey}
          invalidate={invalidate}
          onSuccess={closeAfterSubmit}
        />
      </DialogContent>
    </Dialog>
  );
};

/**
 * Tell the browser the server no longer accepts this credential, so the
 * password manager or platform authenticator can hide or delete it instead of
 * offering a passkey that will only be refused. Best effort by design: the
 * Signals API is missing from older browsers, and it is only meaningful on the
 * vault origin, whose host IS the rpID every passkey here is bound to.
 */
const signalPasskeyRemoved = async (credentialID: string): Promise<void> => {
  if (!isVaultHost()) {
    return;
  }
  await sendSignal({
    signalName: "unknownCredential",
    rpID: globalThis.location.hostname,
    credentialID,
  }).catch(() => undefined);
};

/** Delete one passkey. Controlled by the row's action. */
export const DeletePasskeyDialog = ({
  passkey,
  invalidate,
  open,
  onOpenChange,
}: {
  passkey: UserPasskey;
  invalidate: () => Promise<void>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const deleteMutation = useApiMutation({
    mutationFn: async () =>
      rejectOnAuthClientError(
        authClient.passkey.deletePasskey({ id: passkey.id }),
        "Could not delete the passkey.",
      ),
    onSuccess: async () => {
      toast.success("Passkey removed");
      await signalPasskeyRemoved(passkey.credentialID);
      await invalidate();
      onOpenChange(false);
    },
  });

  const label = passkey.name ?? "this passkey";

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Remove ${label}?`}
      description="You will no longer be able to verify with this passkey. If it is your only one, you will need to add a new passkey before you can unlock the env-vault again. This cannot be undone."
      confirmLabel="Remove passkey"
      isPending={deleteMutation.isPending}
      onConfirm={() => {
        deleteMutation.mutate();
      }}
    />
  );
};
