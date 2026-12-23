import {
  INTERNAL_DISTRIBUTIONS,
  isOtaInstallableDistribution,
  STORE_DISTRIBUTIONS,
} from "@better-update/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import type { BuildAudience, Distribution } from "@better-update/api";

import { ManagementApi } from "../api";
import { auditEntry } from "../audit/logger";
import { assertProjectOwnership } from "../auth/ownership";
import { assertAccess } from "../auth/policy";
import { BuildRuntime } from "../cloudflare/build-runtime";
import { cloudflareEnv } from "../cloudflare/context";
import { generateInstallToken } from "../domain/install-token";
import { BadRequest } from "../errors";
import { toApiBuild, toApiBuildCompatibilityMatrix } from "../http/to-api";
import { toApiBadRequestReadEffect } from "../http/to-api-effect";
import { parsePagination } from "../lib/pagination";
import { BuildRepo, CompatibilityRepo, DebugArtifactRepo } from "../repositories";
import {
  handleCompleteDebugArtifact,
  handleGetDebugArtifactDownload,
  handleListDebugArtifacts,
  handleReserveDebugArtifact,
} from "./build-debug-artifacts";
import {
  handleCompleteInstallArtifact,
  handleReserveInstallArtifact,
} from "./build-install-artifacts";
import { handleCompleteBuild, handleReserveBuild } from "./build-upload";

import type { BuildWithArtifactModel } from "../models";
import type { BuildSortKey, BuildSortOrder } from "../repositories/builds";

const parseBuildSort = (
  value: string | undefined = "-createdAt",
): { readonly sort: BuildSortKey; readonly order: BuildSortOrder } => {
  const order: BuildSortOrder = value.startsWith("-") ? "desc" : "asc";
  const column = value.startsWith("-") ? value.slice(1) : value;
  switch (column) {
    case "createdAt":
    case "platform":
    case "distribution":
    case "runtimeVersion":
    case "appVersion": {
      return { sort: column, order };
    }
    default: {
      return { sort: "createdAt", order: "desc" };
    }
  }
};

const resolveAudience = (
  audience: typeof BuildAudience.Type | undefined,
): readonly (typeof Distribution.Type)[] | undefined => {
  if (audience === "internal") {
    return INTERNAL_DISTRIBUTIONS;
  }
  if (audience === "store") {
    return STORE_DISTRIBUTIONS;
  }
  return undefined;
};

const handleGet = ({ params }: { readonly params: { readonly id: string } }) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      const repo = yield* BuildRepo;
      const build = yield* repo.findById({ id: params.id });
      yield* assertProjectOwnership(build.projectId, "Build");
      yield* assertAccess("build", "read", {
        kind: "build",
        projectId: build.projectId,
        buildId: params.id,
      });

      return toApiBuild(build);
    }),
  );

const handleCompatibilityMatrix = ({ query }: { readonly query: { readonly projectId: string } }) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      yield* assertProjectOwnership(query.projectId);
      yield* assertAccess("build", "read", { kind: "build", projectId: query.projectId });

      const repo = yield* CompatibilityRepo;
      return toApiBuildCompatibilityMatrix(
        yield* repo.getBuildMatrix({ projectId: query.projectId }),
      );
    }),
  );

const handleDelete = ({ params }: { readonly params: { readonly id: string } }) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      const repo = yield* BuildRepo;
      const build = yield* repo.findById({ id: params.id });
      yield* assertProjectOwnership(build.projectId, "Build");
      yield* assertAccess("build", "delete", {
        kind: "build",
        projectId: build.projectId,
        buildId: params.id,
      });

      // A completion that stopped halfway left its reservation, and would store
      // the build again when it is repeated.
      const runtime = yield* BuildRuntime;
      yield* runtime.deleteReservation({ id: params.id });

      // Objects first: only the rows name them, and they go with the build. When
      // a delete fails, the build is still there to be deleted again.
      const debugRepo = yield* DebugArtifactRepo;
      const keys = yield* Effect.all([
        repo.findOwnedR2Keys({ id: params.id }),
        debugRepo.listR2KeysByBuildIds({ buildIds: [params.id] }),
      ]);
      yield* runtime.deleteObjects({ keys: keys.flat() });
      yield* repo.deleteById({
        id: params.id,
        audit: yield* auditEntry({
          action: "build.delete",
          resourceType: "build",
          resourceId: params.id,
          projectId: build.projectId,
        }),
      });

      return { deleted: 1 };
    }),
  );

/**
 * What a device opens to install the build, or `null` when nothing is
 * installable — see `InstallLinkResult` in `@better-update/api`. iOS needs
 * the itms-services manifest (and a provisioning profile that allows a direct
 * install); Android installs the universal APK attached to an `aab` build, or
 * the `apk` artifact itself; a Mac opens the Developer ID-signed DMG / pkg /
 * zip directly (Gatekeeper checks its notarization on first launch), and a
 * Windows or Linux machine its installer or package.
 */
const resolveInstallUrl = (params: {
  readonly build: BuildWithArtifactModel;
  readonly origin: string;
  readonly artifactUrl: string;
  readonly signed: string;
}): string | null => {
  const { build, origin, artifactUrl, signed } = params;
  if (build.platform === "macos" || build.platform === "windows" || build.platform === "linux") {
    return build.artifact === null ? null : artifactUrl;
  }
  if (build.platform === "ios") {
    return isOtaInstallableDistribution(build.distribution) &&
      build.artifact?.format === "ipa" &&
      build.bundleId !== null &&
      build.appVersion !== null
      ? `itms-services://?action=download-manifest&url=${encodeURIComponent(`${origin}/api/builds/${build.id}/install?${signed}`)}`
      : null;
  }
  if (build.installArtifact) {
    return `${origin}/api/builds/${build.id}/install-apk?${signed}`;
  }
  return build.artifact?.format === "apk" ? artifactUrl : null;
};

const handleGetInstallLink = ({ params }: { readonly params: { readonly id: string } }) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      const repo = yield* BuildRepo;
      const build = yield* repo.findById({ id: params.id });
      yield* assertProjectOwnership(build.projectId, "Build");
      yield* assertAccess("build", "read", {
        kind: "build",
        projectId: build.projectId,
        buildId: params.id,
      });

      const runtime = yield* BuildRuntime;
      const installTokenSecret = yield* runtime.getInstallTokenSecret;
      if (!installTokenSecret) {
        return yield* new BadRequest({ message: "Install token secret not configured" });
      }

      const { token, expires } = yield* generateInstallToken(params.id, installTokenSecret).pipe(
        Effect.mapError(() => new BadRequest({ message: "Failed to generate install token" })),
      );

      const env = yield* cloudflareEnv;
      const origin = env.PUBLIC_API_URL;

      const signed = `token=${token}&expires=${expires}`;
      const artifactUrl = `${origin}/api/builds/${params.id}/artifact?${signed}`;

      return {
        token,
        expires,
        artifactUrl,
        installUrl: resolveInstallUrl({ build, origin, artifactUrl, signed }),
      };
    }),
  );

export const BuildsGroupLive = HttpApiBuilder.group(ManagementApi, "builds", (handlers) =>
  handlers
    .handle("reserve", handleReserveBuild)
    .handle("complete", handleCompleteBuild)
    .handle("list", ({ query }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          yield* assertProjectOwnership(query.projectId);
          yield* assertAccess("build", "read", { kind: "build", projectId: query.projectId });

          const repo = yield* BuildRepo;
          const { page, limit, offset } = parsePagination(query);
          const { sort, order } = parseBuildSort(query.sort);

          const audienceDistributions = resolveAudience(query.audience);

          const { items, total } = yield* repo.list({
            projectId: query.projectId,
            ...(query.platform?.length ? { platforms: query.platform } : {}),
            ...(query.profile ? { profile: query.profile } : {}),
            ...(query.runtimeVersion ? { runtimeVersion: query.runtimeVersion } : {}),
            ...(query.fingerprintHash ? { fingerprintHash: query.fingerprintHash } : {}),
            ...(query.distribution?.length ? { distribution: query.distribution } : {}),
            ...(audienceDistributions ? { distributions: audienceDistributions } : {}),
            ...(query.query ? { query: query.query } : {}),
            sort,
            order,
            limit,
            offset,
          });

          return { items: items.map(toApiBuild), total, page, limit };
        }),
      ),
    )
    .handle("get", handleGet)
    .handle("compatibilityMatrix", handleCompatibilityMatrix)
    .handle("delete", handleDelete)
    .handle("getInstallLink", handleGetInstallLink)
    .handle("reserveInstallArtifact", handleReserveInstallArtifact)
    .handle("completeInstallArtifact", handleCompleteInstallArtifact)
    .handle("reserveDebugArtifact", handleReserveDebugArtifact)
    .handle("completeDebugArtifact", handleCompleteDebugArtifact)
    .handle("listDebugArtifacts", handleListDebugArtifacts)
    .handle("getDebugArtifactDownload", handleGetDebugArtifactDownload),
);
