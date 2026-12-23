import {
  addProjectMember,
  invalidateProjectMemberships,
  projectsQueryOptions,
  removeMemberAllProjectsRole,
  removeProjectMember,
  setMemberAllProjectsRole,
  updateProjectMemberRole,
} from "@better-update/api-client/react";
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
import { InputGroup } from "@better-update/ui/components/input-group";
import { Popover } from "@better-update/ui/components/popover";
import { Select } from "@better-update/ui/components/select";
import { Switch } from "@better-update/ui/components/switch";
import { toast } from "@better-update/ui/components/toast";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type {
  MemberProjectMembershipsItem,
  ProjectMemberRoleValue,
} from "@better-update/api-client/react";

import { SearchLoadError } from "../../../components/search-load-error";
import { useServerSearchList } from "../../../components/server-search-combobox";
import { onPicked } from "../../../lib/form-utils";
import { useApiMutation } from "../../../lib/use-api-mutation";
import { DROPDOWN_FETCH_LIMIT } from "../../../queries/constants";

// Centralized project-membership management (Members screen), mirroring the
// credential "Manage projects" dialog: an org-wide ("all projects") switch —
// every project, present and future, org_credential_binding-style — plus a
// per-project checklist backed by the same project-members routes the project
// page uses. Roles combine: the higher of the org-wide and per-project role
// applies (server-side max at query time).

const PROJECT_ROLE_LABELS: Record<ProjectMemberRoleValue, string> = {
  maintainer: "Maintainer",
  developer: "Developer",
  reporter: "Reporter",
};

const DEFAULT_MEMBERSHIP_ROLE: ProjectMemberRoleValue = "developer";

// Keep the Projects column compact: a handful of names, the rest in a popover.
const MAX_VISIBLE_PROJECT_NAMES = 3;

// Below this count the whole checklist is scannable at a glance — no filter box.
const CHECKLIST_FILTER_THRESHOLD = 8;

/** The member a Manage-projects dialog targets. */
export interface ManageProjectsTarget {
  readonly id: string;
  readonly name: string;
}

/** One checklist toggle: role null = leave, isNew = join vs. role change. */
interface MembershipChange {
  readonly projectId: string;
  readonly role: ProjectMemberRoleValue | null;
  readonly isNew: boolean;
}

const membershipToast = (change: MembershipChange): string => {
  if (change.role === null) {
    return "Removed from project";
  }
  return change.isNew ? "Added to project" : "Project role updated";
};

const RoleSelect = ({
  value,
  disabled,
  label,
  onChange,
}: {
  value: ProjectMemberRoleValue;
  disabled: boolean;
  label: string;
  onChange: (role: ProjectMemberRoleValue) => void;
}) => (
  <Select
    size="sm"
    className="w-32"
    aria-label={label}
    items={PROJECT_ROLE_LABELS}
    value={value}
    disabled={disabled}
    onValueChange={onPicked((next: ProjectMemberRoleValue) => {
      if (next !== value) {
        onChange(next);
      }
    })}
  />
);

/**
 * Which projects a member is in.
 *
 * Project names used to be filled pills, one per project — a shape the rest of
 * the app keeps for state, spent here on plain data, three to a row. Names read
 * as names; only the overflow stays a control, because it opens something.
 */
export const MemberProjectsSummary = ({
  summary,
}: {
  summary: MemberProjectMembershipsItem | undefined;
}) => {
  if (summary !== undefined && summary.allProjectsRole !== null) {
    return (
      <span className="text-sm">All projects · {PROJECT_ROLE_LABELS[summary.allProjectsRole]}</span>
    );
  }
  const projects = summary === undefined ? [] : summary.projects;
  if (projects.length === 0) {
    return <span className="text-kumo-subtle text-sm">—</span>;
  }
  const visible = projects.slice(0, MAX_VISIBLE_PROJECT_NAMES);
  const overflowCount = projects.length - visible.length;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sm">
      <span className="truncate">{visible.map((project) => project.projectName).join(", ")}</span>
      {overflowCount > 0 ? (
        <Popover>
          <Popover.Trigger
            className="text-kumo-subtle hover:text-kumo-default shrink-0 cursor-pointer text-xs"
            aria-label={`Show all ${projects.length} projects`}
          >
            +{overflowCount}
          </Popover.Trigger>
          {/* The list bleeds past the popup's own padding so a long roster
              scrolls under the title rather than inside an inset box. */}
          <Popover.Content align="start" className="w-72 gap-2 px-0">
            <Popover.Title className="px-4 text-sm">Projects</Popover.Title>
            <ul className="max-h-64 overflow-y-auto">
              {projects.map((project) => (
                <li
                  key={project.projectId}
                  className="flex items-center justify-between gap-2 px-4 py-1 text-sm"
                >
                  <span className="truncate">{project.projectName}</span>
                  <span className="text-kumo-subtle text-xs">
                    {PROJECT_ROLE_LABELS[project.role]}
                  </span>
                </li>
              ))}
            </ul>
          </Popover.Content>
        </Popover>
      ) : null}
    </span>
  );
};

// Org-wide switch: member of EVERY project, including ones created later —
// the membership analog of the credential All-projects binding. The role
// select feeds the same idempotent PUT, so changing it while on is a re-grant.
const AllProjectsSection = ({
  orgId,
  principalId,
  allProjectsRole,
}: {
  orgId: string;
  principalId: string;
  allProjectsRole: ProjectMemberRoleValue | null;
}) => {
  const queryClient = useQueryClient();
  const mutation = useApiMutation({
    mutationFn: async (next: ProjectMemberRoleValue | null) =>
      next === null
        ? removeMemberAllProjectsRole(principalId)
        : setMemberAllProjectsRole(principalId, next),
    onSuccess: async (_result, next) => {
      toast.success(
        next === null
          ? "Org-wide membership removed — per-project memberships still apply"
          : `Member joined all projects as ${PROJECT_ROLE_LABELS[next]}`,
      );
      await invalidateProjectMemberships(queryClient, orgId);
    },
  });

  const switchId = `all-projects-${principalId}`;
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border p-3">
      <label htmlFor={switchId} className="grid gap-0.5">
        <span className="text-sm font-medium">All projects</span>
        <span className="text-kumo-subtle text-xs">
          Member of every project, including projects created later.
        </span>
      </label>
      <div className="flex items-center gap-2">
        {allProjectsRole === null ? null : (
          <RoleSelect
            value={allProjectsRole}
            disabled={mutation.isPending}
            label="Org-wide role"
            onChange={(role) => {
              mutation.mutate(role);
            }}
          />
        )}
        <Switch
          id={switchId}
          checked={allProjectsRole !== null}
          disabled={mutation.isPending}
          onCheckedChange={(next) => {
            mutation.mutate(next ? DEFAULT_MEMBERSHIP_ROLE : null);
          }}
        />
      </div>
    </div>
  );
};

// The search runs server-side, so an in-flight query has a distinct
// "Searching…" state before the definitive no-match copy.
const ChecklistEmptyState = ({
  list,
}: {
  list: Pick<
    ReturnType<typeof useServerSearchList>,
    "search" | "isPending" | "isError" | "refetch"
  >;
}) => {
  const { refetch } = list;
  if (list.isPending) {
    return <p className="text-kumo-subtle text-sm">Searching…</p>;
  }
  if (list.isError) {
    return <SearchLoadError message="Could not load projects." onRetry={refetch} />;
  }
  const query = list.search.trim();
  if (query === "") {
    return <p className="text-kumo-subtle text-sm">No projects in this organization yet.</p>;
  }
  return <p className="text-kumo-subtle text-sm">No projects match “{query}”.</p>;
};

const MembershipChecklist = ({
  orgId,
  principalId,
  summary,
}: {
  orgId: string;
  principalId: string;
  summary: MemberProjectMembershipsItem | undefined;
}) => {
  // Server-side search: the checklist page is bounded by DROPDOWN_FETCH_LIMIT,
  // so typing queries the whole org instead of filtering the first page.
  const list = useServerSearchList((query) =>
    projectsQueryOptions(
      orgId,
      query
        ? { limit: DROPDOWN_FETCH_LIMIT, query, status: "all" }
        : { limit: DROPDOWN_FETCH_LIMIT, status: "all" },
    ),
  );
  const queryClient = useQueryClient();
  const roleByProjectId = new Map(
    (summary === undefined ? [] : summary.projects).map(
      (project) => [project.projectId, project.role] as const,
    ),
  );

  const toggleMutation = useApiMutation({
    mutationFn: async (input: MembershipChange) => {
      if (input.role === null) {
        return removeProjectMember(input.projectId, principalId, "member");
      }
      if (input.isNew) {
        return addProjectMember(input.projectId, {
          principalType: "member",
          principalId,
          role: input.role,
        });
      }
      return updateProjectMemberRole(input.projectId, principalId, {
        principalType: "member",
        role: input.role,
      });
    },
    onSuccess: async (_result, change) => {
      toast.success(membershipToast(change));
      await invalidateProjectMemberships(queryClient, orgId);
    },
  });

  const visibleProjects = list.items.toSorted((left, right) => left.name.localeCompare(right.name));

  return (
    <div className="grid gap-3">
      {/* The unfiltered count: the search narrows `list.items`, and the box
          must not vanish under the person typing in it. */}
      {list.defaultListCount > CHECKLIST_FILTER_THRESHOLD ? (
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
      <div className="grid max-h-[40vh] gap-2 overflow-y-auto">
        {visibleProjects.length === 0 ? (
          <ChecklistEmptyState list={list} />
        ) : (
          visibleProjects.map((project) => {
            const role = roleByProjectId.get(project.id);
            return (
              <div key={project.id} className="flex min-h-8 items-center gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                  <Checkbox
                    aria-label={project.name}
                    checked={role !== undefined}
                    disabled={toggleMutation.isPending}
                    onCheckedChange={(next) => {
                      toggleMutation.mutate({
                        projectId: project.id,
                        role: next ? DEFAULT_MEMBERSHIP_ROLE : null,
                        isNew: next,
                      });
                    }}
                  />
                  <span className="truncate">{project.name}</span>
                </label>
                {role === undefined ? null : (
                  <RoleSelect
                    value={role}
                    disabled={toggleMutation.isPending}
                    label={`Role on ${project.name}`}
                    onChange={(next) => {
                      toggleMutation.mutate({ projectId: project.id, role: next, isNew: false });
                    }}
                  />
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

// Which projects the member is in, and nothing else: editing them is a row
// action and lives in the row's menu, where every other per-row verb lives. A
// "Manage projects" button repeated down the column read as data, doubled the
// height of every row, and shouted over the names it was standing under.
// Owner/admin rows are implicit maintainers on every project — a standing fact,
// nothing to manage.
export const MemberProjectsCell = ({
  orgRole,
  summary,
}: {
  orgRole: string;
  summary: MemberProjectMembershipsItem | undefined;
}) => {
  if (orgRole === "owner" || orgRole === "admin") {
    return <span className="text-sm">All projects · Implicit maintainer</span>;
  }

  return <MemberProjectsSummary summary={summary} />;
};

// One dialog instance at page level (like RemoveDialog): a cell-hosted dialog
// would remount — and silently close — whenever the memberships query
// invalidates and the table columns rebuild. The parent keeps `target` set
// through the close animation and clears it in onClosed (key-bump pattern).
export const ManageProjectsDialog = ({
  orgId,
  open,
  target,
  summary,
  onClose,
  onClosed,
}: {
  orgId: string;
  open: boolean;
  target: ManageProjectsTarget | null;
  summary: MemberProjectMembershipsItem | undefined;
  onClose: () => void;
  onClosed: () => void;
}) => {
  const [resetKey, setResetKey] = useState(0);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      onOpenChangeComplete={(next) => {
        if (!next) {
          setResetKey((prev) => prev + 1);
          onClosed();
        }
      }}
    >
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Project memberships</DialogTitle>
          <DialogDescription>
            Choose which projects {target === null ? "the member" : target.name} joins. When both an
            org-wide and a per-project role apply, the higher role wins.
          </DialogDescription>
        </DialogHeader>
        {target === null ? null : (
          <div key={resetKey} className="grid gap-4">
            <AllProjectsSection
              orgId={orgId}
              principalId={target.id}
              allProjectsRole={summary === undefined ? null : summary.allProjectsRole}
            />
            <MembershipChecklist orgId={orgId} principalId={target.id} summary={summary} />
          </div>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="secondary" />}>Close</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
