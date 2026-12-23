import { buttonVariants } from "@better-update/ui/components/button";
import { useNavigate } from "@tanstack/react-router";

import type { BuildWithArtifact } from "@better-update/api";

import { DeleteBuildDialog } from "../-delete-build-dialog";
import { InstallLinkDialog } from "../-install-link-dialog";
import {
  DistributionIndicator,
  PlatformIndicator,
} from "../../../../../../components/attribute-badges";
import { DetailHeader } from "../../../../../../components/detail-header";
import { RelativeTime } from "../../../../../../lib/relative-time";

// What names this build: where it runs, how it is handed out, which version it
// is, and when it landed. Runtime and git ref belong to the metadata card below
// — a header that lists every field is the card, printed twice.
const BuildHeaderMeta = ({ build }: { build: BuildWithArtifact }) => (
  <>
    <PlatformIndicator platform={build.platform} />
    <DistributionIndicator distribution={build.distribution} />
    {build.appVersion ? (
      <span className="font-mono text-xs">
        App {build.appVersion}
        {build.buildNumber ? ` (#${build.buildNumber})` : ""}
      </span>
    ) : null}
    <span>
      Created <RelativeTime value={build.createdAt} />
    </span>
  </>
);

/**
 * Detail-page header: shared DetailHeader anatomy with the build's title,
 * meta chips, and install/download/delete actions.
 */
export const BuildDetailHeader = ({
  build,
  orgId,
  projectId,
  projectSlug,
}: {
  build: BuildWithArtifact;
  orgId: string;
  projectId: string;
  projectSlug: string;
}) => {
  const navigate = useNavigate();
  return (
    <DetailHeader
      title={(build.message ?? build.profile) || `Build ${build.id.slice(0, 8)}`}
      meta={<BuildHeaderMeta build={build} />}
      actions={
        <>
          {build.artifact ? (
            <>
              <InstallLinkDialog build={build} buttonVariant="outline" buttonLabel="Install" />
              <a
                aria-label="Download artifact"
                className={buttonVariants({ variant: "secondary" })}
                href={`/api/builds/${build.id}/artifact`}
              >
                Download
              </a>
            </>
          ) : null}
          <DeleteBuildDialog
            build={build}
            orgId={orgId}
            projectId={projectId}
            onDeleted={async () => {
              await navigate({ to: "/projects/$projectSlug/builds", params: { projectSlug } });
            }}
          />
        </>
      }
    />
  );
};
