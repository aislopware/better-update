import { useMountEffect } from "@better-update/react-hooks";
import { inputVariants } from "@better-update/ui/components/input";
import { Kbd } from "@better-update/ui/components/kbd";
import { Sidebar, useSidebar } from "@better-update/ui/components/sidebar";
import { Skeleton } from "@better-update/ui/components/skeleton";
import { TooltipProvider } from "@better-update/ui/components/tooltip";
import { cn } from "@better-update/ui/lib/utils";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Outlet,
  createFileRoute,
  redirect,
  useChildMatches,
  useRouterState,
} from "@tanstack/react-router";
import { Suspense, useState } from "react";
import { z } from "zod";

import { DetailCardSkeleton } from "../../components/skeletons";
import { canCreateOrganization, isSuperadminUser } from "../../lib/access";
import { activateOrganization, subscribeToOrganizationChange } from "../../lib/active-organization";
import { DocumentTitle } from "../../lib/document-title";
import { ErrorBoundary } from "../../lib/error-boundary";
import { HeaderBreadcrumbs } from "./-header-breadcrumbs";
import { OrgSwitcher } from "./-org-switcher";
import { ProjectSwitcher } from "./-project-switcher";
import { AccountNavSections, OrgNavSections, ProjectNavSections } from "./-sidebar-nav";
import { UserMenu } from "./-user-menu";
import { CommandPalette } from "./_app/-command-palette";

const useActiveProjectSlug = (): string | undefined =>
  useChildMatches({
    select: (matches) => {
      const match = matches.find(
        (entry): entry is typeof entry & { params: { projectSlug: string } } =>
          "projectSlug" in entry.params,
      );
      return match?.params.projectSlug;
    },
  });

/**
 * ⌘K entry point, sitting directly under the org switcher the way the Cloudflare
 * dashboard carries it — search is a way of navigating, so it belongs with the
 * nav rather than in the header opposite the account menu.
 *
 * Dressed as a search field, not as a nav row: a row that looks like every other
 * row reads as a destination, while a field announces that typing is the point.
 * The dressing is Kumo's own `inputVariants()`, so the box is the same height,
 * radius, fill and hairline as a real input rather than a hand-tuned lookalike.
 * It stays a button underneath — the palette owns the actual text field.
 *
 * Collapsed, there is no room for a field, so it becomes the square icon button
 * the rest of the rail is made of.
 */
const SidebarSearchButton = ({ onClick }: { onClick: () => void }) => (
  <Sidebar.Group>
    <button
      type="button"
      onClick={onClick}
      className={cn(
        inputVariants(),
        "hover:bg-kumo-control-hover flex w-full cursor-pointer items-center",
        "group-data-[state=collapsed]/sidebar:size-8 group-data-[state=collapsed]/sidebar:justify-center group-data-[state=collapsed]/sidebar:self-center group-data-[state=collapsed]/sidebar:px-0",
      )}
    >
      <MagnifyingGlassIcon className="text-kumo-subtle size-4 shrink-0" />
      {/* The label carries placeholder weight, not body weight — it is a prompt,
          not content. Both it and the hint go with the rail when it collapses. */}
      <span className="text-kumo-subtle flex-1 truncate text-left group-data-[state=collapsed]/sidebar:hidden">
        Quick search…
      </span>
      <Kbd className="group-data-[state=collapsed]/sidebar:hidden">⌘K</Kbd>
    </button>
  </Sidebar.Group>
);

/**
 * Whichever set of places you are among: a project's, the account's, or the
 * organization's. One rail, never two — the account area used to stand its own
 * nav column beside this one.
 */
const SidebarSections = ({
  orgId,
  projectSlug,
  isAccount,
  isSuperadmin,
}: {
  orgId: string;
  projectSlug: string | undefined;
  isAccount: boolean;
  isSuperadmin: boolean;
}) => {
  if (projectSlug) {
    return <ProjectNavSections projectSlug={projectSlug} />;
  }
  if (isAccount) {
    return <AccountNavSections />;
  }
  return <OrgNavSections orgId={orgId} isSuperadmin={isSuperadmin} />;
};

const AppSidebar = ({
  projectSlug,
  isAccount,
  isSuperadmin,
  onSearch,
}: {
  projectSlug: string | undefined;
  isAccount: boolean;
  isSuperadmin: boolean;
  onSearch: () => void;
}) => {
  // Below Kumo's breakpoint this whole thing is a modal sheet, and Kumo leaves
  // dismissing it to whoever put something in it: `Sidebar.MenuButton` is a
  // plain link, so a tap navigated and left the new page underneath the nav —
  // and its backdrop. Every way out of the sheet says so itself. A no-op on
  // desktop, where the rail is drawn from `open`, not `openMobile`.
  const { setOpenMobile } = useSidebar();
  const { activeOrg, orgs, user } = Route.useRouteContext();
  const dismiss = (): void => {
    setOpenMobile(false);
  };
  return (
    // Pinned to the viewport so the nav stays put while a long page scrolls;
    // Kumo's own root is `h-full`, which would let it scroll away with the page.
    //
    // Desktop only, and that is the whole point of the breakpoint: under 768px
    // Kumo swaps the rail for a modal sheet whose own classes are `fixed inset-y-0
    // z-50`, and these are merged in after them. Unprefixed, `sticky` beat `fixed`
    // and the sheet went back into the flex row — 260px of blank column shoving
    // the page off the right edge of the phone — while `z-40` tied it with its own
    // backdrop. `md:` is exactly the complement of Kumo's `max-width: 767px`, so
    // each mode now gets only its own positioning.
    <Sidebar
      className="md:sticky md:top-0 md:z-40 md:h-svh md:self-start"
      // A peek floats the nav over the page rather than pushing it, so it needs
      // the elevation to read as a layer above rather than a slice out of it.
      contentClassName="group-data-[state=peeking]/sidebar:shadow-2xl"
    >
      {/* Matched to the header row so the org trigger lines up with the
        breadcrumb bar and the nav starts under one continuous divider. The
        padding tracks Sidebar.Content's, which narrows as the rail collapses. */}
      <Sidebar.Header className="h-(--header-height) px-2.5 group-not-data-[state=collapsed]/sidebar:px-3">
        <OrgSwitcher activeOrg={activeOrg} orgs={orgs} canCreateOrg={canCreateOrganization(user)} />
      </Sidebar.Header>
      <Sidebar.Content>
        <SidebarSearchButton
          onClick={() => {
            dismiss();
            onSearch();
          }}
        />
        <SidebarSections
          orgId={activeOrg.id}
          projectSlug={projectSlug}
          isAccount={isAccount}
          isSuperadmin={isSuperadmin}
        />
      </Sidebar.Content>
      <Sidebar.Footer>
        {/* Narrowing the rail is a desktop idea — on a phone this is a sheet,
            and the same control there means dismiss. Kumo's trigger does toggle
            the sheet, but it labels itself from the desktop state, so it would
            announce "Collapse sidebar" over a full-width overlay. */}
        <Sidebar.Trigger className="hidden md:flex" />
        <Sidebar.Close className="md:hidden" />
      </Sidebar.Footer>
    </Sidebar>
  );
};

/** To key by the organization, so that it listens for the one on screen. */
const OrganizationChangeListener = ({ organizationId }: { organizationId: string }) => {
  const queryClient = useQueryClient();
  useMountEffect(() => subscribeToOrganizationChange(queryClient, organizationId));
  return null;
};

const AppLayout = () => {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const projectSlug = useActiveProjectSlug();
  const { activeOrg, user } = Route.useRouteContext();
  const [commandOpen, setCommandOpen] = useState(false);
  const isSuperadmin = isSuperadminUser(user);
  return (
    <TooltipProvider>
      <OrganizationChangeListener key={activeOrg.id} organizationId={activeOrg.id} />
      <DocumentTitle />
      {/* Peekable: hovering the collapsed rail floats the full nav back over
          the page, so collapsing costs nothing to navigate from. */}
      <Sidebar.Provider peekable>
        <AppSidebar
          projectSlug={projectSlug}
          isAccount={pathname === "/account" || pathname.startsWith("/account/")}
          isSuperadmin={isSuperadmin}
          onSearch={() => {
            setCommandOpen(true);
          }}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Location on the left, account on the right, and nothing else — the
              Cloudflare header is a place marker, not a toolbar. Search moved
              into the nav, so the right side is the account menu alone. */}
          <header className="bg-kumo-base/80 border-kumo-line sticky top-0 z-30 flex h-(--header-height) shrink-0 items-center justify-between gap-2 border-b px-4 backdrop-blur lg:px-6">
            <div className="flex min-w-0 items-center gap-1">
              {/* Below Kumo's 768px breakpoint the sidebar is an offcanvas
                  sheet, so its own footer trigger is off screen. Labelled here
                  because Kumo's default reads the desktop expand/collapse
                  state, which this button never touches. */}
              <Sidebar.Trigger className="-ml-1 md:hidden" aria-label="Open navigation" />
              <Suspense fallback={<Skeleton className="h-7 w-32 rounded-md" />}>
                <ProjectSwitcher orgId={activeOrg.id} currentProjectSlug={projectSlug} />
              </Suspense>
              <HeaderBreadcrumbs projectSlug={projectSlug} />
            </div>
            <UserMenu user={user} />
          </header>
          {/* The measure is Kumo's own: past ~1400px a table stops being
              readable and starts being a stretch, so the page centres rather
              than filling whatever width the monitor has. Padding follows the
              same ladder its page blocks use. */}
          <main className="min-w-0 flex-1">
            <div className="mx-auto w-full max-w-[1400px] p-6 md:p-8 lg:px-10 lg:py-9">
              <ErrorBoundary>
                <Suspense fallback={<DetailCardSkeleton rows={3} columns={2} />}>
                  {/* Keyed, because a switch can stay on the same page, which
                      would keep the rows and drafts of the one before. */}
                  <Outlet key={activeOrg.id} />
                </Suspense>
              </ErrorBoundary>
            </div>
          </main>
        </div>
        <CommandPalette
          open={commandOpen}
          onOpenChange={setCommandOpen}
          orgId={activeOrg.id}
          projectSlug={projectSlug}
          isSuperadmin={isSuperadmin}
        />
      </Sidebar.Provider>
    </TooltipProvider>
  );
};

const appSearchSchema = z.object({
  // The organization to open the page in, for an address that outlives the
  // session. It is dropped once that organization is active.
  // eslint-disable-next-line unicorn/prefer-top-level-await -- zod's .catch() is a sync validator fallback, not a Promise handler
  org: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/_authed/_app")({
  validateSearch: appSearchSchema,
  beforeLoad: async ({ context, search }) => {
    const [firstOrg] = context.orgs;
    if (!firstOrg) {
      // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject, typescript/only-throw-error -- TanStack Router idiom: throw redirect preserves typed `to` inference
      throw redirect({ to: "/onboarding" });
    }
    const activeOrgId = context.session.session.activeOrganizationId;
    if (search.org !== undefined) {
      /* eslint-disable functional/no-throw-statements, functional/no-promise-reject, typescript/only-throw-error -- TanStack Router idiom: throw redirect preserves typed `to` inference */
      // Never the page of an organization that was not asked for.
      if (!context.orgs.some((org) => org.id === search.org)) {
        throw redirect({ to: "/", replace: true });
      }
      // A failure rejects, for an error with a retry, for the same reason.
      if (search.org !== activeOrgId) {
        await activateOrganization(context.queryClient, search.org);
      }
      throw redirect({
        to: ".",
        search: (prev) => ({ ...prev, org: undefined }),
        hash: true,
        replace: true,
      });
      /* eslint-enable functional/no-throw-statements, functional/no-promise-reject, typescript/only-throw-error */
    }
    const activeOrg = context.orgs.find((org) => org.id === activeOrgId) ?? firstOrg;
    if (activeOrg.id !== activeOrgId) {
      // eslint-disable-next-line functional/no-try-statements -- a failed activation must not take the page down: the next navigation tries again
      try {
        await activateOrganization(context.queryClient, activeOrg.id);
      } catch {
        // Non-fatal
      }
    }
    return { activeOrg };
  },
  component: AppLayout,
});
