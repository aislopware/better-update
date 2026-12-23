import {
  branchesQueryKey,
  buildCompatibilityMatrixQueryKey,
  buildsQueryKey,
  channelsQueryKey,
  projectBySlugQueryKey,
  projectQueryKey,
  projectsQueryKey,
  updateDetailsQueryKey,
  updateGroupDetailsQueryKey,
  updatesQueryKey,
} from "@better-update/api-client/react";
import { safeJsonParse } from "@better-update/safe-json";
import { Effect } from "effect";

import type { ProjectDetail } from "@better-update/api-client/react";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";

export const readUpdateEnvironment = (extraJson: string | null | undefined): string | undefined => {
  if (!extraJson) {
    return undefined;
  }
  const parsed = safeJsonParse(extraJson);
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- extraJson is always a JSON object written by our CLI
  const value = (parsed as Record<string, unknown>)["environment"];
  return typeof value === "string" ? value : undefined;
};

const invalidateAll = async (
  queryClient: QueryClient,
  queryKeys: readonly QueryKey[],
): Promise<void> =>
  Effect.runPromise(
    Effect.asVoid(
      Effect.all(
        queryKeys.map((queryKey) =>
          Effect.promise(async () => queryClient.invalidateQueries({ queryKey })),
        ),
        { concurrency: "unbounded" },
      ),
    ),
  );

export const invalidateUpdates = async (
  queryClient: QueryClient,
  orgId: string,
  projectId: string,
): Promise<void> =>
  invalidateAll(queryClient, [
    updatesQueryKey(orgId, projectId),
    buildCompatibilityMatrixQueryKey(orgId, projectId),
  ]);

export const invalidateChannels = async (
  queryClient: QueryClient,
  orgId: string,
  projectId: string,
): Promise<void> =>
  invalidateAll(queryClient, [
    channelsQueryKey(orgId, projectId),
    buildCompatibilityMatrixQueryKey(orgId, projectId),
  ]);

export const invalidateBuilds = async (
  queryClient: QueryClient,
  orgId: string,
  projectId: string,
): Promise<void> =>
  invalidateAll(queryClient, [
    buildsQueryKey(orgId, projectId),
    buildCompatibilityMatrixQueryKey(orgId, projectId),
  ]);

/** Channels and updates, their pages included, carry the name of their branch. */
export const invalidateBranches = async (
  queryClient: QueryClient,
  orgId: string,
  projectId: string,
): Promise<void> =>
  invalidateAll(queryClient, [
    branchesQueryKey(orgId, projectId),
    channelsQueryKey(orgId, projectId),
    updatesQueryKey(orgId, projectId),
    updateDetailsQueryKey(orgId, projectId),
    updateGroupDetailsQueryKey(orgId, projectId),
    buildCompatibilityMatrixQueryKey(orgId, projectId),
  ]);

type ProjectIdentity = Pick<ProjectDetail, "id" | "organizationId" | "slug">;

/**
 * Refreshes a project after it changed, the copy in the route context included.
 * The project layout reads its by-slug entry as static, which ignores
 * invalidation, so that one is refetched before the context is rebuilt from it.
 */
export const invalidateProjects = async (
  queryClient: QueryClient,
  router: AnyRouter,
  { id, organizationId, slug }: ProjectIdentity,
): Promise<void> => {
  await invalidateAll(queryClient, [
    projectsQueryKey(organizationId),
    projectQueryKey(organizationId, id),
  ]);
  await queryClient.refetchQueries({
    queryKey: projectBySlugQueryKey(organizationId, slug),
    type: "all",
  });
  await router.invalidate();
};

/**
 * Drops a deleted project. Its by-slug entry must go too: a project created
 * under the same slug would open with the deleted one's id. Call it after
 * leaving the project's pages, which would otherwise fetch it again.
 */
export const forgetProject = async (
  queryClient: QueryClient,
  { id, organizationId, slug }: ProjectIdentity,
): Promise<void> => {
  queryClient.removeQueries({ queryKey: projectQueryKey(organizationId, id) });
  queryClient.removeQueries({ queryKey: projectBySlugQueryKey(organizationId, slug) });
  await queryClient.invalidateQueries({ queryKey: projectsQueryKey(organizationId) });
};
