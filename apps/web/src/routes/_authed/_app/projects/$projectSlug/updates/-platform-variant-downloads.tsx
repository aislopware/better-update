import { updateAnalyticsQueryOptions } from "@better-update/api-client/react";
import { useSuspenseQuery } from "@tanstack/react-query";

export const PlatformVariantDownloads = ({
  orgId,
  projectId,
  updateId,
}: {
  orgId: string;
  projectId: string;
  updateId: string;
}) => {
  const { data } = useSuspenseQuery(updateAnalyticsQueryOptions(orgId, projectId, updateId, "30d"));
  // The zero of an outage means "not asked", not "never downloaded".
  return data.unavailable ? (
    <span className="text-kumo-subtle">Unavailable</span>
  ) : (
    <>{data.totalRequests.toLocaleString()}</>
  );
};
