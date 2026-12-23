import { Skeleton } from "@better-update/ui/components/skeleton";
import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";

import { DetailCardSkeleton } from "../../../../../components/skeletons";
import { IosCredentialSections } from "./-ios-credential-sections";
import { IosDetailHeader } from "./-ios-detail-header";

const HeaderSkeleton = () => (
  <div className="flex flex-col gap-3">
    <Skeleton className="h-4 w-48 rounded" />
    <Skeleton className="h-8 w-72 rounded" />
  </div>
);

// The shape of what arrives: a section heading over the credential records,
// rather than one grey slab standing in for both sections at once.
const SectionSkeleton = () => (
  <div className="flex flex-col gap-4">
    <Skeleton className="h-4 w-32 rounded" />
    <DetailCardSkeleton rows={1} columns={4} hasDescription={false} />
    <DetailCardSkeleton rows={1} columns={4} hasDescription={false} />
  </div>
);

const IosCredentialsDetail = () => {
  const { activeOrg, project } = Route.useRouteContext();
  const { projectSlug, bundleIdentifier } = Route.useParams();
  const orgId = activeOrg.id;
  const projectId = project.id;

  return (
    <div className="flex w-full flex-col gap-4">
      <Suspense fallback={<HeaderSkeleton />}>
        <IosDetailHeader
          orgId={orgId}
          projectId={projectId}
          projectSlug={projectSlug}
          bundleIdentifier={bundleIdentifier}
        />
      </Suspense>
      <Suspense fallback={<SectionSkeleton />}>
        <IosCredentialSections
          orgId={orgId}
          projectId={projectId}
          projectSlug={projectSlug}
          bundleIdentifier={bundleIdentifier}
        />
      </Suspense>
    </div>
  );
};

export const Route = createFileRoute(
  "/_authed/_app/projects/$projectSlug/credentials/ios/$bundleIdentifier",
)({
  component: IosCredentialsDetail,
});
