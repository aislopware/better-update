import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";

import { DetailHeader } from "../../../../../../components/detail-header";
import { DetailCardSkeleton } from "../../../../../../components/skeletons";
import { FingerprintContent } from "./-fingerprint-content";

const FingerprintSkeleton = () => (
  <div className="flex w-full flex-col gap-4">
    <DetailHeader title="Fingerprint" />
    <DetailCardSkeleton rows={3} columns={1} />
    <DetailCardSkeleton rows={3} columns={1} />
  </div>
);

const FingerprintPage = () => {
  const { projectSlug, hash } = Route.useParams();
  const { activeOrg, project } = Route.useRouteContext();
  return (
    <Suspense fallback={<FingerprintSkeleton />}>
      <FingerprintContent
        // A new fingerprint starts on page 1 of both lists.
        key={hash}
        orgId={activeOrg.id}
        projectId={project.id}
        projectSlug={projectSlug}
        hash={hash}
      />
    </Suspense>
  );
};

export const Route = createFileRoute("/_authed/_app/projects/$projectSlug/fingerprints/$hash")({
  component: FingerprintPage,
});
