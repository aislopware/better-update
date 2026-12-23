import { compact } from "@better-update/type-guards";
import { queryOptions } from "@tanstack/react-query";

import type {
  BuildAudience as BuildAudienceSchema,
  BuildPlatform as BuildPlatformSchema,
  BuildSort as BuildSortSchema,
  BuildSortColumn as BuildSortColumnSchema,
  DebugArtifactType as DebugArtifactTypeSchema,
  Distribution as DistributionSchema,
} from "@better-update/api";

import { runApi } from "../index";

export const buildsQueryKey = (orgId: string, projectId: string) =>
  ["org", orgId, "projects", projectId, "builds"] as const;

export const buildQueryKey = (orgId: string, buildId: string) =>
  ["org", orgId, "build", buildId] as const;

export const buildCompatibilityMatrixQueryKey = (orgId: string, projectId: string) =>
  ["org", orgId, "projects", projectId, "build-compatibility-matrix"] as const;

export type BuildSortColumn = typeof BuildSortColumnSchema.Type;
export type BuildSort = typeof BuildSortSchema.Type;

export type BuildDistribution = typeof DistributionSchema.Type;

/** A build's platform: the OTA platforms plus `macos`, which builds but never takes updates. */
export type BuildPlatformValue = typeof BuildPlatformSchema.Type;

export type BuildAudience = typeof BuildAudienceSchema.Type;

export interface BuildsFilters {
  readonly platform?: readonly BuildPlatformValue[];
  readonly profile?: string;
  readonly runtimeVersion?: string;
  readonly fingerprintHash?: string;
  readonly distribution?: readonly BuildDistribution[];
  readonly audience?: BuildAudience;
  readonly query?: string;
  readonly page?: number;
  readonly limit?: number;
  readonly sort?: BuildSort;
}

export const buildsQueryOptions = (orgId: string, projectId: string, filters?: BuildsFilters) =>
  queryOptions({
    queryKey: [...buildsQueryKey(orgId, projectId), filters ?? {}],
    queryFn: async ({ signal }) =>
      runApi(
        (api) =>
          api.builds.list({
            query: compact({
              projectId,
              platform: filters?.platform,
              profile: filters?.profile,
              runtimeVersion: filters?.runtimeVersion,
              fingerprintHash: filters?.fingerprintHash,
              distribution: filters?.distribution,
              audience: filters?.audience,
              query: filters?.query,
              page: filters?.page,
              limit: filters?.limit,
              sort: filters?.sort,
            }),
          }),
        signal,
      ),
    staleTime: 30_000,
  });

export const buildQueryOptions = (orgId: string, buildId: string) =>
  queryOptions({
    queryKey: buildQueryKey(orgId, buildId),
    queryFn: async ({ signal }) =>
      runApi((api) => api.builds.get({ params: { id: buildId } }), signal),
    staleTime: 30_000,
  });

export const buildCompatibilityMatrixQueryOptions = (orgId: string, projectId: string) =>
  queryOptions({
    queryKey: buildCompatibilityMatrixQueryKey(orgId, projectId),
    queryFn: async ({ signal }) =>
      runApi((api) => api.builds.compatibilityMatrix({ query: { projectId } }), signal),
    staleTime: 30_000,
  });

export const deleteBuild = async (id: string) =>
  runApi((api) => api.builds.delete({ params: { id } }));

export const fetchInstallLink = async (buildId: string) =>
  runApi((api) => api.builds.getInstallLink({ params: { id: buildId } }));

export const buildDebugArtifactsQueryKey = (orgId: string, buildId: string) =>
  ["org", orgId, "build", buildId, "debug-artifacts"] as const;

export const buildDebugArtifactsQueryOptions = (orgId: string, buildId: string) =>
  queryOptions({
    queryKey: buildDebugArtifactsQueryKey(orgId, buildId),
    queryFn: async ({ signal }) =>
      runApi((api) => api.builds.listDebugArtifacts({ params: { id: buildId } }), signal),
    staleTime: 30_000,
  });

/** Short-lived presigned download URL for a stored debug artifact. */
export const fetchDebugArtifactDownload = async (
  buildId: string,
  type: typeof DebugArtifactTypeSchema.Type,
) => runApi((api) => api.builds.getDebugArtifactDownload({ params: { id: buildId, type } }));
