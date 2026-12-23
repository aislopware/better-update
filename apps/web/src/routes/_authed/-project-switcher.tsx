import { projectBySlugQueryOptions, projectsQueryOptions } from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import { CommandPalette as Palette } from "@better-update/ui/components/command-palette";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@better-update/ui/components/dialog";
import { Popover } from "@better-update/ui/components/popover";
import { CaretUpDownIcon, CheckIcon, FolderIcon, PlusIcon } from "@phosphor-icons/react";
import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import type { ReactNode } from "react";

import { SearchLoadError } from "../../components/search-load-error";
import { fireAndForget } from "../../lib/data-table";
import { EntityAvatar } from "../../lib/entity-avatar";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { useFormDialog } from "../../lib/use-form-dialog";
import { DROPDOWN_FETCH_LIMIT } from "../../queries/constants";
import { CreateProjectFormContent } from "./_app/projects/-create-dialog";

/**
 * The switcher reuses the command palette's panel — the same component minus
 * its dialog — so one keyboard model covers both: type to narrow, arrows to
 * move, Enter to go. The two standing actions are entries in their own groups
 * rather than chrome around the list, which is what keeps them reachable from
 * the keyboard.
 */
interface SwitcherItem {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly checked: boolean;
  readonly run: () => void;
}

interface SwitcherGroup {
  readonly id: string;
  readonly label?: string;
  readonly items: SwitcherItem[];
}

/**
 * The name comes from the project itself, which its route already cached: the
 * recent list holds neither archived projects nor those past its limit. That
 * list and then the slug stand in until the project is there.
 */
const CurrentProjectName = ({
  orgId,
  slug,
  recentName,
}: {
  orgId: string;
  slug: string;
  recentName: string | undefined;
}) => {
  const { data: project, isError } = useQuery(projectBySlugQueryOptions(orgId, slug));
  return project?.name ?? recentName ?? (isError ? "Unknown project" : slug);
};

const switcherTrigger = (label: ReactNode) => (
  <Button variant="ghost" size="sm" className="h-7 min-w-0 shrink gap-1.5 px-2 font-medium">
    <span className="truncate">{label}</span>
    <CaretUpDownIcon weight="bold" className="text-kumo-subtle size-3 shrink-0" />
  </Button>
);

interface ProjectSwitcherProps {
  readonly orgId: string;
  /** Undefined on org-level pages — the switcher then shows "All Projects". */
  readonly currentProjectSlug: string | undefined;
}

export const ProjectSwitcher = ({ orgId, currentProjectSlug }: ProjectSwitcherProps) => {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { draft, setDraft, settled, isSearching, isSettling } = useDebouncedValue();
  const [createOpen, setCreateOpen] = useState(false);
  const {
    formKey: createFormKey,
    closeAfterSubmit: closeCreate,
    handleOpenChangeComplete: handleCreateOpenChangeComplete,
  } = useFormDialog(setCreateOpen);

  // Recent projects are the default list; typing switches to a server-side
  // search across the whole org (the recent list is bounded to the most
  // recently active N).
  const { data: recent } = useSuspenseQuery(
    projectsQueryOptions(orgId, { limit: DROPDOWN_FETCH_LIMIT }),
  );
  const searchResults = useQuery({
    ...projectsQueryOptions(orgId, { limit: DROPDOWN_FETCH_LIMIT, query: settled }),
    enabled: settled !== "",
    placeholderData: keepPreviousData,
  });
  const searchedItems = searchResults.data?.items;
  const projects = (isSearching ? searchedItems : recent.items) ?? [];
  const isSearchPending = isSettling || searchResults.isPending || searchResults.isPlaceholderData;
  const { refetch } = searchResults;
  const isSearchError =
    isSearching && !isSearchPending && searchResults.isError && searchedItems === undefined;

  const currentProjectName =
    currentProjectSlug === undefined ? (
      "All Projects"
    ) : (
      <CurrentProjectName
        orgId={orgId}
        slug={currentProjectSlug}
        recentName={recent.items.find((project) => project.slug === currentProjectSlug)?.name}
      />
    );

  const groups: SwitcherGroup[] = [
    {
      id: "all",
      items: [
        {
          id: "all-projects",
          label: "All Projects",
          icon: <FolderIcon weight="bold" className="size-4" />,
          checked: !currentProjectSlug,
          run: () => {
            fireAndForget(router.navigate({ to: "/projects" }));
          },
        },
      ],
    },
    {
      id: "projects",
      label: "Projects",
      items: projects.map((project) => ({
        id: project.id,
        label: project.name,
        icon: (
          <EntityAvatar
            name={project.name}
            seed={project.slug}
            image={project.logoUrl}
            size="sm"
            shape="square"
          />
        ),
        checked: project.slug === currentProjectSlug,
        run: () => {
          if (project.slug !== currentProjectSlug) {
            fireAndForget(
              router.navigate({
                to: "/projects/$projectSlug",
                params: { projectSlug: project.slug },
              }),
            );
          }
        },
      })),
    },
    {
      id: "create",
      items: [
        {
          id: "create-project",
          label: "Create project",
          icon: <PlusIcon weight="bold" className="size-4" />,
          checked: false,
          run: () => {
            setCreateOpen(true);
          },
        },
      ],
    },
    // A group with no entries still draws its heading, so drop it and let
    // the manual empty state below explain why the list is short.
  ].filter((group) => group.items.length > 0);

  const select = (item: SwitcherItem): void => {
    setOpen(false);
    item.run();
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(next: boolean) => {
          if (!next) {
            setDraft("");
          }
        }}
      >
        <Popover.Trigger render={switcherTrigger(currentProjectName)} />
        <Popover.Content className="w-72 p-0" align="start">
          <Popover.Title className="sr-only">Projects</Popover.Title>
          <Palette.Panel
            items={groups}
            value={draft}
            onValueChange={setDraft}
            itemToStringValue={(group: SwitcherGroup) => group.label ?? group.id}
            className="max-h-96 bg-transparent"
          >
            <Palette.Input placeholder="Search projects…" />
            <Palette.List className="ring-0">
              <Palette.Results>
                {(group: SwitcherGroup) => (
                  <Palette.Group key={group.id} items={group.items}>
                    {group.label === undefined ? null : (
                      <Palette.GroupLabel>{group.label}</Palette.GroupLabel>
                    )}
                    <Palette.Items>
                      {(item: SwitcherItem) => (
                        <Palette.Item
                          key={item.id}
                          value={item}
                          onClick={() => {
                            select(item);
                          }}
                        >
                          <span className="text-kumo-subtle flex shrink-0 items-center">
                            {item.icon}
                          </span>
                          <span className="truncate">{item.label}</span>
                          {item.checked ? (
                            <CheckIcon weight="bold" className="text-kumo-subtle ml-auto size-4" />
                          ) : null}
                        </Palette.Item>
                      )}
                    </Palette.Items>
                  </Palette.Group>
                )}
              </Palette.Results>
              {isSearchError ? (
                <SearchLoadError
                  className="justify-center px-3 py-4"
                  message="Could not load projects."
                  onRetry={refetch}
                />
              ) : null}
              {projects.length === 0 && !isSearchError ? (
                <p className="text-kumo-subtle py-6 text-center text-sm">
                  {isSearching && isSearchPending ? "Searching…" : "No projects found."}
                </p>
              ) : null}
            </Palette.List>
          </Palette.Panel>
        </Popover.Content>
      </Popover>
      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onOpenChangeComplete={handleCreateOpenChangeComplete}
      >
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Create a project</DialogTitle>
            <DialogDescription>
              Projects organize your OTA updates and deployment channels.
            </DialogDescription>
          </DialogHeader>
          <CreateProjectFormContent key={createFormKey} orgId={orgId} onSuccess={closeCreate} />
        </DialogContent>
      </Dialog>
    </>
  );
};
