import { updateOrganization } from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import { Input } from "@better-update/ui/components/input";
import { toast } from "@better-update/ui/components/toast";
import { useForm } from "@tanstack/react-form";

import { SettingCard } from "../../../../components/setting-card";
import { useRefreshOrganizations } from "../../../../lib/active-organization";
import { getFieldError, nameSchema, slugSchema } from "../../../../lib/form-utils";
import { safeSubmit, useApiMutation } from "../../../../lib/use-api-mutation";

// The slug does not follow the name here, as it does when an organization is
// created: scripts already select the organization by it.
export const OrgGeneralForm = ({ name, slug }: { name: string; slug: string }) => {
  const refreshOrganizations = useRefreshOrganizations();

  const updateOrgMutation = useApiMutation({
    mutationFn: async (input: { name: string; slug: string }) => updateOrganization(input),
    onSuccess: async () => {
      toast.success("Organization updated");
      await refreshOrganizations();
    },
  });

  const form = useForm({
    defaultValues: { name, slug },
    onSubmit: async ({ value }) => {
      await safeSubmit(updateOrgMutation.mutateAsync({ ...value, name: value.name.trim() }));
    },
  });

  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        await form.handleSubmit();
      }}
    >
      {/* The two labelled fields below are the organization's details; a line
          saying so above them is the card's own title in a sentence. */}
      <SettingCard
        title="General"
        footer={
          <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
            {([canSubmit, isSubmitting]) => (
              <Button
                variant="primary"
                type="submit"
                disabled={!canSubmit || Boolean(isSubmitting)}
                loading={Boolean(isSubmitting)}
              >
                Save changes
              </Button>
            )}
          </form.Subscribe>
        }
      >
        <div className="grid gap-4">
          <form.Field
            name="name"
            validators={{
              onBlur: ({ value }) => {
                const result = nameSchema.safeParse(value);
                return result.success ? undefined : result.error.issues[0]?.message;
              },
            }}
          >
            {(field) => {
              const errorMessage = getFieldError(field);
              return (
                <Input
                  label="Organization name"
                  error={errorMessage}
                  id="org-name"
                  value={field.state.value}
                  onChange={(event) => {
                    field.handleChange(event.target.value);
                  }}
                  onBlur={field.handleBlur}
                />
              );
            }}
          </form.Field>

          <form.Field
            name="slug"
            validators={{
              onBlur: ({ value }) => {
                const result = slugSchema.safeParse(value);
                return result.success ? undefined : result.error.issues[0]?.message;
              },
            }}
          >
            {(field) => {
              const errorMessage = getFieldError(field);
              return (
                <Input
                  label="URL slug"
                  error={errorMessage}
                  id="org-slug"
                  value={field.state.value}
                  onChange={(event) => {
                    field.handleChange(event.target.value);
                  }}
                  onBlur={field.handleBlur}
                />
              );
            }}
          </form.Field>
        </div>
      </SettingCard>
    </form>
  );
};
