import { iosBundleConfigurationsQueryOptions } from "@better-update/api-client/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";

import { IosBuildCredentialsSection } from "./-ios-build-credentials";
import { IosNotFoundEmpty } from "./-ios-detail-header";
import { sortConfigsByDistribution } from "./-ios-detail-shared";
import { IosServiceCredentialsSection } from "./-ios-service-credentials";

/**
 * Everything bound to one bundle identifier. A binding belongs to a single
 * distribution, so the one picked here decides what both sections show.
 */
export const IosCredentialSections = ({
  orgId,
  projectId,
  projectSlug,
  bundleIdentifier,
}: {
  orgId: string;
  projectId: string;
  projectSlug: string;
  bundleIdentifier: string;
}) => {
  const { data: configsResult } = useSuspenseQuery(
    iosBundleConfigurationsQueryOptions(orgId, projectId),
  );
  const configs = sortConfigsByDistribution(
    configsResult.items.filter((config) => config.bundleIdentifier === bundleIdentifier),
  );
  // Undefined means "not chosen yet" and resolves to the first distribution.
  const [selectedType, setSelectedType] = useState<string>();
  const activeConfig =
    configs.find((config) => config.distributionType === selectedType) ?? configs.at(0);

  if (activeConfig === undefined) {
    return <IosNotFoundEmpty projectSlug={projectSlug} bundleIdentifier={bundleIdentifier} />;
  }

  return (
    <>
      <IosBuildCredentialsSection
        orgId={orgId}
        bundleIdentifier={bundleIdentifier}
        configs={configs}
        activeConfig={activeConfig}
        onDistributionChange={setSelectedType}
      />
      <IosServiceCredentialsSection orgId={orgId} configs={configs} activeConfig={activeConfig} />
    </>
  );
};
