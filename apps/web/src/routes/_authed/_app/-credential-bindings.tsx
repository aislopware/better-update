import {
  appleTeamsQueryKey,
  androidUploadKeystoresQueryKey,
  ascApiKeysQueryKey,
  bindCredentialToAllProjects,
  bindCredentialToProject,
  credentialBindingsQueryKey,
  googleServiceAccountKeysQueryKey,
  projectsQueryOptions,
  unbindCredentialFromAllProjects,
  unbindCredentialFromProject,
} from "@better-update/api-client/react";
import { Badge } from "@better-update/ui/components/badge";
import { Button } from "@better-update/ui/components/button";
import { Checkbox } from "@better-update/ui/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@better-update/ui/components/dialog";
import { DropdownMenu } from "@better-update/ui/components/dropdown";
import { InputGroup } from "@better-update/ui/components/input-group";
import { Popover } from "@better-update/ui/components/popover";
import { Switch } from "@better-update/ui/components/switch";
import { toast } from "@better-update/ui/components/toast";
import { cn } from "@better-update/ui/lib/utils";
import { FolderIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { CredentialBindingTypeValue } from "@better-update/api";

import { SearchLoadError } from "../../../components/search-load-error";
import { useServerSearchList } from "../../../components/server-search-combobox";
import { RowActionsMenu } from "../../../lib/data-table";
import { useApiMutation } from "../../../lib/use-api-mutation";
import { DROPDOWN_FETCH_LIMIT } from "../../../queries/constants";

// Credential→project bindings (GITLAB-RBAC-SPEC §1a): an org credential is
// usable in a project only when bound to it — unbound means org-admins-only.
// `appleTeam` bindings cascade to every child credential and the team's
// devices, so team-scoped rows surface their team's projects read-only.
// An ORG-WIDE binding ("All projects") covers every project, present and
// future — no per-project rows needed.

/** The binding fields every org credential carries. */
interface CredentialBindings {
  readonly boundProjectIds: readonly string[];
  readonly boundProjects: readonly { readonly id: string; readonly name: string }[];
  readonly boundToAllProjects: boolean;
}

// Credential list queries whose `boundProjectIds` change with a bind/unbind of
// each resource type — an appleTeam binding also cascades into team-scoped
// ASC key rows.
const AFFECTED_LIST_KEYS: Record<
  CredentialBindingTypeValue,
  (orgId: string) => readonly (readonly unknown[])[]
> = {
  appleTeam: (orgId) => [appleTeamsQueryKey(orgId), ascApiKeysQueryKey(orgId)],
  ascApiKey: (orgId) => [ascApiKeysQueryKey(orgId)],
  googleServiceAccountKey: (orgId) => [googleServiceAccountKeysQueryKey(orgId)],
  androidUploadKeystore: (orgId) => [androidUploadKeystoresQueryKey(orgId)],
};

// Keep the Projects column compact: a handful of chips, the rest in a popover.
const MAX_VISIBLE_PROJECT_CHIPS = 3;

// Below this count the whole checklist is scannable at a glance — no filter box.
const CHECKLIST_FILTER_THRESHOLD = 8;

/** Which projects a credential is bound to — the Projects column, data only. */
export const BoundProjectsCell = ({
  boundProjectIds,
  boundProjects,
  boundToAllProjects,
}: CredentialBindings) => {
  if (boundToAllProjects) {
    return <Badge variant="secondary">All projects</Badge>;
  }
  if (boundProjectIds.length === 0) {
    return <span className="text-kumo-subtle text-xs">Not bound to any project</span>;
  }
  // The server names only the projects this user may open.
  const unnamedCount = boundProjectIds.length - boundProjects.length;
  const visible = boundProjects.slice(0, MAX_VISIBLE_PROJECT_CHIPS);
  const overflowCount = boundProjects.length - visible.length;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((project) => (
        <Badge key={project.id} variant="secondary">
          {project.name}
        </Badge>
      ))}
      {overflowCount > 0 ? (
        <Popover>
          <Popover.Trigger
            className="cursor-pointer"
            aria-label={`Show all ${boundProjects.length} bound projects`}
          >
            <Badge variant="outline">+{overflowCount}</Badge>
          </Popover.Trigger>
          {/* The list bleeds past the popup's own padding so a long roster
              scrolls under the title rather than inside an inset box. */}
          <Popover.Content align="start" className="w-64 gap-2 px-0">
            <Popover.Title className="px-4 text-sm">Bound projects</Popover.Title>
            <ul className="max-h-64 overflow-y-auto">
              {boundProjects
                .toSorted((left, right) => left.name.localeCompare(right.name))
                .map((project) => (
                  <li key={project.id} className="px-4 py-1 text-sm">
                    {project.name}
                  </li>
                ))}
            </ul>
          </Popover.Content>
        </Popover>
      ) : null}
      {unnamedCount > 0 ? (
        <span className="text-kumo-subtle text-xs">
          {boundProjects.length > 0 ? "and " : ""}
          {unnamedCount} {unnamedCount === 1 ? "project" : "projects"} you cannot open
        </span>
      ) : null}
    </div>
  );
};

// Org-wide toggle: bound to EVERY project, including ones created later —
// the answer to "stop ticking each project by hand".
const AllProjectsToggle = ({
  orgId,
  resourceType,
  resourceId,
  boundToAllProjects,
}: {
  orgId: string;
  resourceType: CredentialBindingTypeValue;
  resourceId: string;
  boundToAllProjects: boolean;
}) => {
  const queryClient = useQueryClient();
  const toggleMutation = useApiMutation({
    mutationFn: async (next: boolean) =>
      next
        ? bindCredentialToAllProjects({ resourceType, resourceId })
        : unbindCredentialFromAllProjects({ resourceType, resourceId }),
    onSuccess: async (_result, next) => {
      toast.success(
        next
          ? "Credential bound to all projects"
          : "All-projects binding removed — explicit per-project bindings still apply",
      );
      await Promise.all(
        AFFECTED_LIST_KEYS[resourceType](orgId).map(async (queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
  });

  const switchId = `all-projects-${resourceType}-${resourceId}`;
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border p-3">
      <label htmlFor={switchId} className="grid gap-0.5">
        <span className="text-sm font-medium">All projects</span>
        <span className="text-kumo-subtle text-xs">
          Usable in every project, including projects created later.
        </span>
      </label>
      <Switch
        id={switchId}
        checked={boundToAllProjects}
        disabled={toggleMutation.isPending}
        onCheckedChange={(next) => {
          toggleMutation.mutate(next);
        }}
      />
    </div>
  );
};

// The search runs server-side, so an in-flight query has a distinct
// "Searching…" state before the definitive no-match copy.
const ChecklistEmptyState = ({ query, isPending }: { query: string; isPending: boolean }) => {
  if (isPending) {
    return <p className="text-kumo-subtle text-sm">Searching…</p>;
  }
  return <p className="text-kumo-subtle text-sm">No projects match “{query}”.</p>;
};

const BindingsChecklist = ({
  orgId,
  resourceType,
  resourceId,
  boundProjectIds,
  disabled,
}: {
  orgId: string;
  resourceType: CredentialBindingTypeValue;
  resourceId: string;
  boundProjectIds: readonly string[];
  disabled: boolean;
}) => {
  // Server-side search: the checklist page is bounded by DROPDOWN_FETCH_LIMIT,
  // so typing queries the whole org instead of filtering the first page.
  const firstPageOptions = projectsQueryOptions(orgId, {
    limit: DROPDOWN_FETCH_LIMIT,
    status: "all",
  });
  const list = useServerSearchList((query) =>
    query
      ? projectsQueryOptions(orgId, { limit: DROPDOWN_FETCH_LIMIT, query, status: "all" })
      : firstPageOptions,
  );
  const { refetch } = list;
  // `list.items` narrows with the search; these decisions need the whole page.
  const firstPage = useQuery(firstPageOptions);
  const queryClient = useQueryClient();
  const toggleMutation = useApiMutation({
    mutationFn: async (input: { readonly projectId: string; readonly next: boolean }) =>
      input.next
        ? bindCredentialToProject({ projectId: input.projectId, resourceType, resourceId })
        : unbindCredentialFromProject({ projectId: input.projectId, resourceType, resourceId }),
    onSuccess: async (_result, { projectId, next }) => {
      toast.success(next ? "Credential bound to project" : "Credential unbound from project");
      await Promise.all([
        ...AFFECTED_LIST_KEYS[resourceType](orgId).map(async (queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
        queryClient.invalidateQueries({ queryKey: credentialBindingsQueryKey(orgId, projectId) }),
      ]);
    },
  });

  if (firstPage.isPending) {
    return <p className="text-kumo-subtle text-sm">Loading projects…</p>;
  }
  if (firstPage.data === undefined) {
    return <SearchLoadError message="Could not load projects." onRetry={refetch} />;
  }
  if (firstPage.data.items.length === 0) {
    return <p className="text-kumo-subtle text-sm">No projects in this organization yet.</p>;
  }

  const visibleProjects = list.items.toSorted((left, right) => left.name.localeCompare(right.name));

  return (
    <div className="grid gap-3">
      {firstPage.data.items.length > CHECKLIST_FILTER_THRESHOLD ? (
        <InputGroup>
          <InputGroup.Input
            type="search"
            value={list.search}
            aria-label="Filter projects"
            placeholder="Filter projects…"
            onChange={(event) => {
              list.handleSearchChange(event.target.value);
            }}
          />
          <InputGroup.Addon>
            <MagnifyingGlassIcon />
          </InputGroup.Addon>
        </InputGroup>
      ) : null}
      <div className="grid max-h-[40vh] gap-3 overflow-y-auto">
        {list.isError ? (
          <SearchLoadError message="Could not load projects." onRetry={refetch} />
        ) : null}
        {visibleProjects.length === 0 && !list.isError ? (
          <ChecklistEmptyState query={list.search.trim()} isPending={list.isPending} />
        ) : (
          visibleProjects.map((project) => (
            <label
              key={project.id}
              className={cn("flex items-center gap-2 text-sm", disabled && "opacity-50")}
            >
              <Checkbox
                aria-label={project.name}
                checked={boundProjectIds.includes(project.id)}
                disabled={disabled || toggleMutation.isPending}
                onCheckedChange={(next) => {
                  toggleMutation.mutate({ projectId: project.id, next });
                }}
              />
              <span>{project.name}</span>
            </label>
          ))
        )}
      </div>
    </div>
  );
};

/**
 * The row's menu, and the binding dialog it opens — org-wide via the
 * All-projects switch, or per project via the checklist (disabled while
 * org-wide is on: every project is already covered).
 *
 * The verb used to be a button under the chips in the Projects column, which
 * doubled the height of every row to repeat a word the reader was not looking
 * for. It lives where the app's other per-row verbs live. The dialog is the
 * menu's sibling rather than its child, so dismissing the menu does not tear it
 * down; its body is keyed so mutation state resets after the close animation.
 */
export const BindingRowActions = ({
  orgId,
  resourceType,
  resourceId,
  resourceLabel,
  boundProjectIds,
  boundToAllProjects,
}: {
  orgId: string;
  resourceType: CredentialBindingTypeValue;
  resourceId: string;
  resourceLabel: string;
  boundProjectIds: readonly string[];
  boundToAllProjects: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const [resetKey, setResetKey] = useState(0);

  return (
    <>
      <RowActionsMenu label={`Actions for ${resourceLabel}`}>
        <DropdownMenu.Item
          icon={FolderIcon}
          onClick={() => {
            setOpen(true);
          }}
        >
          Manage projects
        </DropdownMenu.Item>
      </RowActionsMenu>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(next) => {
          if (!next) {
            setResetKey((prev) => prev + 1);
          }
        }}
      >
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Bound projects</DialogTitle>
            <DialogDescription>
              Choose which projects can use {resourceLabel}. An unbound credential is usable by org
              admins only.
            </DialogDescription>
          </DialogHeader>
          <div key={resetKey} className="grid gap-4">
            <AllProjectsToggle
              orgId={orgId}
              resourceType={resourceType}
              resourceId={resourceId}
              boundToAllProjects={boundToAllProjects}
            />
            <BindingsChecklist
              orgId={orgId}
              resourceType={resourceType}
              resourceId={resourceId}
              boundProjectIds={boundProjectIds}
              disabled={boundToAllProjects}
            />
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Close</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

// Team-scoped ASC keys (and other Apple-team children) inherit the team's
// bindings (§1a cascade) and manage nothing of their own — read-only chips.
export const InheritedProjectsCell = ({
  boundProjectIds,
  boundProjects,
  boundToAllProjects,
}: CredentialBindings) => (
  <div className="flex flex-col items-start gap-1">
    <BoundProjectsCell
      boundProjectIds={boundProjectIds}
      boundProjects={boundProjects}
      boundToAllProjects={boundToAllProjects}
    />
    {boundProjectIds.length === 0 && !boundToAllProjects ? null : (
      <span className="text-kumo-subtle text-xs">Inherited from team</span>
    )}
  </div>
);
