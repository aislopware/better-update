import { branchesQueryOptions, createChannel } from "@better-update/api-client/react";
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
import { Field } from "@better-update/ui/components/field";
import { FieldGroup } from "@better-update/ui/components/field-layout";
import { Input } from "@better-update/ui/components/input";
import { toast } from "@better-update/ui/components/toast";
import { PlusIcon } from "@phosphor-icons/react";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  ServerSearchCombobox,
  useServerSearchList,
} from "../../../../../components/server-search-combobox";
import { getFieldError, requiredStringSchema } from "../../../../../lib/form-utils";
import { safeSubmit, useApiMutation } from "../../../../../lib/use-api-mutation";
import { useFormDialog } from "../../../../../lib/use-form-dialog";
import { DROPDOWN_FETCH_LIMIT } from "../../../../../queries/constants";
import { invalidateChannels } from "./-update-helpers";

interface CreateChannelFormValues {
  name: string;
  branchId: string;
}

const useCreateChannelForm = (onSubmit: (value: CreateChannelFormValues) => Promise<void>) =>
  useForm({
    defaultValues: { name: "", branchId: "" } satisfies CreateChannelFormValues,
    onSubmit: async ({ value }) => {
      await onSubmit(value);
    },
  });

type CreateChannelFormApi = ReturnType<typeof useCreateChannelForm>;

// Server-searched branch picker: projects can outgrow the dropdown fetch
// limit, so the option list is the first page and typing searches all branches.
const BranchField = ({
  form,
  orgId,
  projectId,
}: {
  form: CreateChannelFormApi;
  orgId: string;
  projectId: string;
}) => {
  const list = useServerSearchList((query) =>
    branchesQueryOptions(
      orgId,
      projectId,
      query ? { limit: DROPDOWN_FETCH_LIMIT, query } : { limit: DROPDOWN_FETCH_LIMIT },
    ),
  );
  const { refetch } = list;
  return (
    <form.Field
      name="branchId"
      validators={{
        onChange: ({ value }) => {
          const result = requiredStringSchema.safeParse(value);
          return result.success ? undefined : "Branch is required";
        },
      }}
    >
      {(field) => {
        const errorMessage = getFieldError(field);
        return (
          <Field label="Branch" error={errorMessage}>
            <ServerSearchCombobox
              value={field.state.value}
              onValueChange={(next) => {
                field.handleChange(next);
              }}
              options={list.items.map((branch) => ({ value: branch.id, label: branch.name }))}
              search={list.search}
              onSearchChange={list.handleSearchChange}
              isPending={list.isPending}
              isError={list.isError}
              onRetry={refetch}
              defaultListTruncated={list.defaultListTruncated}
              placeholder="Select a branch"
              searchPlaceholder="Search branches…"
              emptyMessage="No branches found."
              ariaLabel="Branch"
              invalid={Boolean(errorMessage)}
            />
          </Field>
        );
      }}
    </form.Field>
  );
};

const CreateChannelForm = ({
  orgId,
  projectId,
  onSuccess,
}: {
  orgId: string;
  projectId: string;
  onSuccess: () => void;
}) => {
  const queryClient = useQueryClient();

  const createChannelMutation = useApiMutation({
    mutationFn: async (input: { name: string; branchId: string }) =>
      createChannel({ projectId, name: input.name, branchId: input.branchId }),
    onSuccess: async () => {
      toast.success("Channel created");
      await invalidateChannels(queryClient, orgId, projectId);
      onSuccess();
    },
  });

  const form = useCreateChannelForm(async (value) => {
    await safeSubmit(
      createChannelMutation.mutateAsync({
        name: value.name.trim(),
        branchId: value.branchId,
      }),
    );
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
          name="name"
          validators={{
            onBlur: ({ value }) => {
              const result = requiredStringSchema.safeParse(value.trim());
              return result.success ? undefined : "Name is required";
            },
          }}
        >
          {(field) => {
            const errorMessage = getFieldError(field);
            return (
              <Input
                label="Name"
                error={errorMessage}
                id="channel-name"
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value);
                }}
                placeholder="e.g. production, staging"
              />
            );
          }}
        </form.Field>

        <BranchField form={form} orgId={orgId} projectId={projectId} />
      </FieldGroup>

      <DialogFooter>
        <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
        <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting] as const}>
          {([canSubmit, isSubmitting]) => (
            <Button
              variant="primary"
              type="submit"
              disabled={!canSubmit || isSubmitting}
              loading={isSubmitting}
              icon={<PlusIcon weight="bold" />}
            >
              Create channel
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
};

export const CreateChannelDialog = ({ orgId, projectId }: { orgId: string; projectId: string }) => {
  const [open, setOpen] = useState(false);
  const { formKey, closeAfterSubmit, handleOpenChangeComplete } = useFormDialog(setOpen);

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={handleOpenChangeComplete}>
      <Button
        variant="primary"
        icon={<PlusIcon weight="bold" />}
        onClick={() => {
          setOpen(true);
        }}
      >
        Create channel
      </Button>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Create a channel</DialogTitle>
          <DialogDescription>
            Create a new channel linked to a branch for distributing updates.
          </DialogDescription>
        </DialogHeader>
        <CreateChannelForm
          key={formKey}
          orgId={orgId}
          projectId={projectId}
          onSuccess={closeAfterSubmit}
        />
      </DialogContent>
    </Dialog>
  );
};
