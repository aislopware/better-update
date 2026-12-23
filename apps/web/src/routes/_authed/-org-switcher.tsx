import { DropdownMenu } from "@better-update/ui/components/dropdown";
import { useSidebar } from "@better-update/ui/components/sidebar";
import { CaretUpDownIcon, PlusIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { renderSwitcherIndicator } from "../../components/switcher-indicator";
import { activateOrganization, openActiveOrganization } from "../../lib/active-organization";
import { EntityAvatar } from "../../lib/entity-avatar";
import { useApiMutation } from "../../lib/use-api-mutation";
import { CreateOrgDialog } from "./-create-org-dialog";

// Sits in the sidebar header, so it has to survive the collapse: the avatar is
// the only part that stays, and the label column is what the shrinking width
// clips away.
const renderOrgTrigger = (
  name: string,
  slug: string | undefined,
  image: string | null | undefined,
) => (
  <button
    type="button"
    aria-label="Switch organization"
    className="hover:bg-kumo-tint data-[popup-open]:bg-kumo-tint focus-visible:ring-kumo-brand flex h-10 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-1 text-left outline-hidden focus-visible:ring-2"
  >
    <EntityAvatar
      name={name}
      seed={slug ?? name}
      image={image}
      shape="square"
      className="size-8 shrink-0"
    />
    <div className="grid min-w-0 flex-1 leading-tight">
      <span className="truncate text-sm font-medium">{name}</span>
      <span className="text-kumo-subtle truncate text-xs">{slug}</span>
    </div>
    <CaretUpDownIcon weight="bold" className="text-kumo-subtle size-3.5 shrink-0" />
  </button>
);

interface SwitcherOrg {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly logo?: string | null | undefined;
}

export const OrgSwitcher = ({
  activeOrg,
  orgs,
  canCreateOrg,
}: {
  readonly activeOrg: SwitcherOrg;
  readonly orgs: readonly SwitcherOrg[];
  readonly canCreateOrg: boolean;
}) => {
  const router = useRouter();
  const queryClient = useQueryClient();
  // Switching org navigates, and on a phone this trigger sits inside the modal
  // sheet — so the sheet has to stand down with it. See `NavSection`.
  const { setOpenMobile } = useSidebar();
  const [menuOpen, setMenuOpen] = useState(false);
  const [createOrgOpen, setCreateOrgOpen] = useState(false);

  const switchOrg = useApiMutation({
    mutationFn: async (orgId: string) => activateOrganization(queryClient, orgId),
    onSuccess: async () => {
      await openActiveOrganization(queryClient, router, "/projects");
      setMenuOpen(false);
      setOpenMobile(false);
    },
  });

  const switchingOrgId = switchOrg.isPending ? switchOrg.variables : undefined;

  const handleOrgSwitch = (orgId: string): void => {
    if (switchOrg.isPending) {
      return;
    }
    if (orgId === activeOrg.id) {
      setMenuOpen(false);
      return;
    }
    switchOrg.mutate(orgId);
  };

  return (
    <>
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(next) => {
          // Keep the menu (and its per-org spinner) visible while a switch is
          // in flight; it closes itself once the new org has loaded.
          if (next || !switchOrg.isPending) {
            setMenuOpen(next);
          }
        }}
      >
        <DropdownMenu.Trigger
          render={renderOrgTrigger(activeOrg.name, activeOrg.slug, activeOrg.logo)}
        />
        {/* Default w-(--anchor-width) matches the expanded trigger (canonical
            team-switcher look); min-w keeps it usable in icon-collapsed mode. */}
        <DropdownMenu.Content align="start" side="bottom" sideOffset={4} className="min-w-56">
          <DropdownMenu.Group>
            <DropdownMenu.Label>Organizations</DropdownMenu.Label>
            <DropdownMenu.Separator />
            {orgs.map((org) => {
              const isSwitching = switchingOrgId === org.id;
              const isActive = org.id === activeOrg.id;
              return (
                <DropdownMenu.Item
                  key={org.id}
                  onClick={() => {
                    handleOrgSwitch(org.id);
                  }}
                  data-pending={isSwitching || undefined}
                  disabled={switchOrg.isPending && !isSwitching}
                  closeOnClick={false}
                >
                  <EntityAvatar
                    name={org.name}
                    seed={org.slug}
                    image={org.logo}
                    size="sm"
                    shape="square"
                  />
                  <span className="flex-1 truncate">{org.name}</span>
                  {renderSwitcherIndicator(isSwitching, isActive)}
                </DropdownMenu.Item>
              );
            })}
          </DropdownMenu.Group>
          {canCreateOrg && (
            <>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onClick={() => {
                  setOpenMobile(false);
                  setCreateOrgOpen(true);
                }}
                disabled={switchOrg.isPending}
              >
                <PlusIcon weight="bold" className="size-4" />
                <span>Create organization</span>
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu>
      {canCreateOrg && <CreateOrgDialog open={createOrgOpen} onOpenChange={setCreateOrgOpen} />}
    </>
  );
};
