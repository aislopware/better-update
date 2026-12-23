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
import { Input } from "@better-update/ui/components/input";
import { Link } from "@better-update/ui/components/link";
import { toast } from "@better-update/ui/components/toast";
import { FingerprintIcon, LockKeyOpenIcon } from "@phosphor-icons/react";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { SignInAgainButton } from "../../../../components/sign-in-again-button";
import {
  authClient,
  isSessionNotFreshError,
  rejectOnAuthClientError,
} from "../../../../lib/auth-client";
import { runPasskeyStepUp } from "../../../../lib/env-vault/step-up";
import { unlockEnvVault } from "../../../../lib/env-vault/unlock";
import { getFieldError, requiredStringSchema } from "../../../../lib/form-utils";
import { safeSubmit, useApiMutation } from "../../../../lib/use-api-mutation";
import { useFormDialog } from "../../../../lib/use-form-dialog";
import { passkeysQueryOptions } from "../../../../queries/auth";

import type { UnlockedEnvVault } from "../../../../lib/env-vault/use-env-vault";

const PASSKEY_NAME = "Env vault passkey";

/**
 * Below-the-passphrase hint. Until the passkey list resolves we show nothing (so
 * we never wrongly nag "no passkey" after one was just added); once it's known we
 * either offer inline enrollment (none yet) or link to the management page.
 */
const PasskeyPrompt = ({
  hasPasskey,
  enrolling,
  onAdd,
}: {
  hasPasskey: boolean | undefined;
  enrolling: boolean;
  onAdd: () => void;
}) => {
  if (hasPasskey === undefined) {
    return null;
  }
  if (hasPasskey) {
    return (
      <p className="text-kumo-subtle text-sm">
        Manage your passkeys in <Link href="/account/passkeys">account settings</Link>.
      </p>
    );
  }
  return (
    <p className="text-kumo-subtle text-sm">
      No passkey yet?{" "}
      <Link
        // eslint-disable-next-line jsx-a11y/control-has-associated-label -- the Link supplies this button's label as its children
        render={<button type="button" disabled={enrolling} onClick={onAdd} />}
      >
        Add a passkey
      </Link>
    </p>
  );
};

const UnlockForm = ({
  orgId,
  onUnlocked,
  onSuccess,
}: {
  orgId: string;
  onUnlocked: (vault: UnlockedEnvVault) => void;
  onSuccess: () => void;
}) => {
  const queryClient = useQueryClient();
  const passkeysQuery = useQuery(passkeysQueryOptions);

  const enrollMutation = useApiMutation({
    mutationFn: async () =>
      rejectOnAuthClientError(
        authClient.passkey.addPasskey({ name: PASSKEY_NAME }),
        "Could not add a passkey.",
      ),
    onSuccess: async () => {
      toast.success("Passkey added. Now verify to unlock.");
      await queryClient.invalidateQueries({ queryKey: passkeysQueryOptions.queryKey });
    },
  });

  const unlockMutation = useApiMutation({
    mutationFn: async (input: { passphrase: string }) => {
      await runPasskeyStepUp();
      return unlockEnvVault(orgId, input.passphrase);
    },
    onSuccess: (vault) => {
      toast.success("Env vault unlocked");
      onUnlocked(vault);
      onSuccess();
    },
  });

  const form = useForm({
    defaultValues: { passphrase: "" },
    onSubmit: async ({ value }) => {
      await safeSubmit(unlockMutation.mutateAsync({ passphrase: value.passphrase }));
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
      <FieldGroup>
        <form.Field
          name="passphrase"
          validators={{
            onBlur: ({ value }) =>
              requiredStringSchema.safeParse(value).success ? undefined : "Passphrase is required",
          }}
        >
          {(field) => {
            const errorMessage = getFieldError(field);
            return (
              <Input
                label="Account passphrase"
                error={errorMessage}
                id="env-vault-passphrase"
                type="password"
                autoComplete="off"
                placeholder="Your env-vault account passphrase"
                value={field.state.value}
                onChange={(event) => {
                  field.handleChange(event.target.value);
                }}
                onBlur={field.handleBlur}
              />
            );
          }}
        </form.Field>
        {isSessionNotFreshError(enrollMutation.error) ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-kumo-subtle text-sm">
              You signed in more than a day ago. Sign in again to add a passkey.
            </p>
            <SignInAgainButton />
          </div>
        ) : (
          <PasskeyPrompt
            hasPasskey={
              passkeysQuery.data === undefined ? undefined : passkeysQuery.data.length > 0
            }
            enrolling={enrollMutation.isPending}
            onAdd={() => {
              enrollMutation.mutate();
            }}
          />
        )}
      </FieldGroup>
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
              Verify &amp; unlock
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
};

/**
 * Unlock the org's env vault for this browser session: a WebAuthn step-up
 * (re-proving the cookie session) followed by the account passphrase, which
 * decrypts the account key and unwraps the env-vault key locally. On success the
 * unwrapped key is cached in sessionStorage and handed to the caller via
 * `onUnlocked`. Only rendered on the dedicated vault origin (host-gated upstream).
 */
export const EnvVaultUnlockDialog = ({
  orgId,
  onUnlocked,
}: {
  orgId: string;
  onUnlocked: (vault: UnlockedEnvVault) => void;
}) => {
  const [open, setOpen] = useState(false);
  const { formKey, closeAfterSubmit, handleOpenChangeComplete } = useFormDialog(setOpen);

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={handleOpenChangeComplete}>
      <DialogTrigger
        render={<Button variant="secondary" icon={<LockKeyOpenIcon weight="bold" />} />}
      >
        Unlock env vault
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Unlock the env vault</DialogTitle>
          <DialogDescription>
            Verify with a passkey, then enter your account passphrase to decrypt and edit
            environment variable values in this browser session.
          </DialogDescription>
        </DialogHeader>
        <UnlockForm
          key={formKey}
          orgId={orgId}
          onUnlocked={onUnlocked}
          onSuccess={closeAfterSubmit}
        />
      </DialogContent>
    </Dialog>
  );
};
