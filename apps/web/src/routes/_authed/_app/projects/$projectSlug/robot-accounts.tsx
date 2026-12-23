import { meQueryOptions, projectRobotAccountsQueryOptions } from "@better-update/api-client/react";
import { Empty } from "@better-update/ui/components/empty";
import { LockIcon, RobotIcon } from "@phosphor-icons/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";

import type { MeResult } from "@better-update/api-client/react";

import { CliCommandBlock } from "../../../../../components/cli-command-block";
import { PageHeader } from "../../../../../components/page-header";
import { TableSkeleton } from "../../../../../components/skeletons";
import { ProjectRobotsTable } from "./-project-robots-table";

// Robot visibility is maintainer-gated (GITLAB-RBAC-SPEC §1b): org owner/admin
// are implicit maintainers everywhere; everyone else needs an explicit
// maintainer row on THIS project. UX only — the endpoint stays IAM-gated and
// simply returns nothing for lower ranks.
const canViewProjectRobots = (me: MeResult, projectId: string): boolean =>
  me.orgRole === "owner" || me.orgRole === "admin" || me.projectRoles[projectId] === "maintainer";

const EmptyRobots = ({ projectId }: { projectId: string }) => (
  <Empty
    icon={<RobotIcon className="text-kumo-inactive size-10" />}
    title="No robot accounts yet"
    description="Robot accounts are created from the CLI on a maintainer device, minted together with their vault access."
    contents={
      <CliCommandBlock
        commands={[
          `better-update credentials robot create --project ${projectId} --role developer`,
        ]}
      />
    }
  />
);

const MaintainerRequired = () => (
  <Empty
    icon={<LockIcon className="text-kumo-inactive size-10" />}
    title="Maintainer access required"
    description="Only project maintainers (and organization owners/admins) can see the robot accounts of this project."
  />
);

const ProjectRobotsContent = () => {
  const { activeOrg, project } = Route.useRouteContext();
  const { data: me } = useSuspenseQuery(meQueryOptions(activeOrg.id));

  if (!canViewProjectRobots(me, project.id)) {
    return <MaintainerRequired />;
  }
  return <ProjectRobotsList projectId={project.id} />;
};

const ProjectRobotsList = ({ projectId }: { projectId: string }) => {
  const { data: items } = useSuspenseQuery(projectRobotAccountsQueryOptions(projectId));

  if (items.length === 0) {
    return <EmptyRobots projectId={projectId} />;
  }
  return <ProjectRobotsTable projectId={projectId} items={items} />;
};

const ProjectRobotsPage = () => (
  <div className="flex flex-col gap-4">
    <PageHeader
      title="Robot accounts"
      // Not "one robot per project": nothing enforces that, and this page
      // routinely lists two. What the reader needs is which half of the
      // lifecycle happens here.
      description="CI identities for this project. Rename and re-role them here; creating, rotating and revoking stay CLI-only."
    />
    <Suspense fallback={<TableSkeleton columns={4} rows={3} hasFooter={false} />}>
      <ProjectRobotsContent />
    </Suspense>
  </div>
);

export const Route = createFileRoute("/_authed/_app/projects/$projectSlug/robot-accounts")({
  component: ProjectRobotsPage,
});
