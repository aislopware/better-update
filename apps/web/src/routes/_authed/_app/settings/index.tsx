import {
  isOrganizationLogoContentType,
  removeOrganizationLogo,
  uploadOrganizationLogo,
} from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import { toast } from "@better-update/ui/components/toast";
import { createFileRoute } from "@tanstack/react-router";
import { useRef } from "react";

import type { ChangeEvent } from "react";

import { PageHeader } from "../../../../components/page-header";
import { SettingCard } from "../../../../components/setting-card";
import { assertCapability } from "../../../../lib/access";
import { useRefreshOrganizations } from "../../../../lib/active-organization";
import { EntityAvatar } from "../../../../lib/entity-avatar";
import { useApiMutation } from "../../../../lib/use-api-mutation";
import { DeleteOrgSection } from "./-delete-org-section";
import { OrgGeneralForm } from "./-org-general-form";

// Mirrors the server-side cap (handlers/logo-helpers.ts MAX_LOGO_BYTES = 2 MiB);
// checked here for instant feedback before the upload round-trip.
const MAX_LOGO_BYTES = 2_097_152;

const OrgLogoSection = () => {
  const refreshOrganizations = useRefreshOrganizations();
  const inputRef = useRef<HTMLInputElement>(null);
  const { activeOrg } = Route.useRouteContext();

  const onSuccess = async (title: string) => {
    toast.success(title);
    await refreshOrganizations();
  };

  const uploadMutation = useApiMutation({
    mutationFn: async (file: File) => uploadOrganizationLogo(file),
    onSuccess: async () => onSuccess("Logo updated"),
  });

  const removeMutation = useApiMutation({
    mutationFn: async () => removeOrganizationLogo(),
    onSuccess: async () => onSuccess("Logo removed"),
  });

  const busy = uploadMutation.isPending || removeMutation.isPending;

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset so re-picking the same file fires onChange again.
    event.target.value = "";
    if (!file) {
      return;
    }
    if (!isOrganizationLogoContentType(file.type)) {
      toast.error("Use a PNG, JPEG, WebP, or SVG image");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      toast.error("Logo must be 2 MB or smaller");
      return;
    }
    uploadMutation.mutate(file);
  };

  return (
    <SettingCard
      title="Logo"
      description="Shown across the dashboard. PNG, JPEG, WebP, or SVG up to 2 MB."
      footer={
        <>
          {activeOrg.logo ? (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                removeMutation.mutate();
              }}
              loading={removeMutation.isPending}
            >
              Remove
            </Button>
          ) : null}
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            loading={uploadMutation.isPending}
          >
            {activeOrg.logo ? "Replace logo" : "Upload logo"}
          </Button>
        </>
      }
    >
      <div className="flex items-center gap-4">
        <EntityAvatar
          name={activeOrg.name}
          seed={activeOrg.slug}
          image={activeOrg.logo}
          shape="square"
          className="size-16"
        />
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          hidden
          onChange={handleFileChange}
        />
      </div>
    </SettingCard>
  );
};

// Capped to a readable measure. A table wants every pixel of a wide screen; a
// settings form does not — a single line of description running the full width
// of a 1500px window is a paragraph nobody's eye can track back from.
const Settings = () => {
  const { activeOrg } = Route.useRouteContext();
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      {/* No description: it listed the three cards under it — "update details or
          permanently delete" — which each of them says on its own header. */}
      <PageHeader title="Organization settings" />
      <OrgLogoSection />
      {/* Keyed, because a form that was touched ignores new default values: it
          would save the name of one organization to the next. */}
      <OrgGeneralForm key={activeOrg.id} name={activeOrg.name} slug={activeOrg.slug} />
      <DeleteOrgSection orgId={activeOrg.id} name={activeOrg.name} slug={activeOrg.slug} />
    </div>
  );
};

export const Route = createFileRoute("/_authed/_app/settings/")({
  beforeLoad: async ({ context }) => {
    await assertCapability(context.queryClient, context.activeOrg.id, "canManageOrgSettings");
  },
  component: Settings,
});
