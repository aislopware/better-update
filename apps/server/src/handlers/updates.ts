import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import type { CreateUpdateBody } from "@better-update/api";

import { ManagementApi } from "../api";
import { replacingBaseline } from "../application/embedded-baseline-patches";
import { logAudit } from "../audit/logger";
import { assertBranchWriteAccess } from "../auth/branch-access";
import { CurrentActor } from "../auth/current-actor";
import { assertProjectOwnership } from "../auth/ownership";
import { assertAccess } from "../auth/policy";
import { UpdateCoordinator } from "../cloudflare/update-coordinator";
import { validateEmbeddedBaselineId } from "../domain/embedded-baseline-validation";
import { rolloutRefusal } from "../domain/rollout-refusal";
import { verifySignedUpdate } from "../domain/signed-update-verification";
import { publishedUpdateId, validateUpdatePublishInput } from "../domain/update-publish-validation";
import { BadRequest, Conflict, NotFound } from "../errors";
import { toApiUpdate } from "../http/to-api";
import { toApiBadRequestReadEffect, toApiWriteEffect } from "../http/to-api-effect";
import { toApiPatchBaseCandidate } from "../http/to-api-patch";
import { toDbNull } from "../lib/nullable";
import { parsePagination } from "../lib/pagination";
import { BranchRepo, ProjectRepo, UpdateRepo } from "../repositories";
import { handleDeleteGroup } from "./update-delete";
import { resolvePublishBranch } from "./update-destination";
import { assertUpdatesAccess, findUpdateGroup } from "./update-group-access";
import {
  prepareRepublishUpdates,
  resolveRepublishDestination,
  resolveRepublishSource,
} from "./update-republish";
import {
  handleCompleteSourcemap,
  handleGetSourcemap,
  handleGetSourcemapDownload,
  handleReserveSourcemap,
} from "./update-sourcemaps";
import { clampPatchBaseLimit, parseUpdateSort } from "./updates-helpers";
import { assertAssetsExist, resolvePatchBaseBranchId } from "./updates-read-scope";

/**
 * Resolve the project a publish lands in.
 *
 * `projectId` wins outright — it is the identifier every read path already uses,
 * so reads and writes agree. `slug` is honoured only when no id was sent (a CLI
 * older than the projectId field): Expo infers slug from the app `name`, so slug
 * alone can silently resolve to another tenant's project inside the same org.
 * Cross-org reach is blocked by `assertProjectOwnership` at the call site, which
 * 404s rather than 403s.
 */
const resolvePublishTarget = (payload: typeof CreateUpdateBody.Type) =>
  Effect.gen(function* () {
    const projectRepo = yield* ProjectRepo;
    if (payload.projectId !== undefined) {
      return yield* projectRepo.findById({ id: payload.projectId });
    }
    if (payload.slug === undefined) {
      return yield* new BadRequest({
        message:
          "Missing publish target: send `projectId` (preferred) or `slug` in the update payload.",
      });
    }
    const ctx = yield* CurrentActor;
    return yield* projectRepo.findBySlug({
      organizationId: ctx.organizationId,
      slug: payload.slug,
    });
  });

const handleCreateUpdate = ({ payload }: { readonly payload: typeof CreateUpdateBody.Type }) =>
  toApiWriteEffect(
    Effect.gen(function* () {
      // NOTE: the publish gate runs in `resolvePublishBranch` below — not here.
      // Everything before it is read-only validation. Read/delete of stored
      // updates gate at the update's BRANCH environment (the branch name), so
      // environment-scoped grants apply; a project-wide grant still covers them
      // by prefix.

      // Embedded-baseline id gate (trust boundary, id+isEmbedded correlated only
      // here): when isEmbedded:true the id is REQUIRED + lowercase-UUID-validated
      // so the baseline row id equals the binary's app.manifest UUID. Non-embedded
      // creates are a no-op (the render-then-sign id keeps flowing). Ownership is
      // still gated below via assertProjectOwnership before any write, so a
      // client-pinned id can only land under a project the caller owns.
      yield* validateEmbeddedBaselineId({
        id: payload.id,
        isEmbedded: payload.isEmbedded ?? false,
      });

      const manifestId = yield* validateUpdatePublishInput({
        runtimeVersion: payload.runtimeVersion,
        assets: payload.assets,
        extra: payload.extra,
        isRollback: payload.isRollback ?? false,
        manifestBody: toDbNull(payload.manifestBody),
        directiveBody: toDbNull(payload.directiveBody),
      });
      const updateId = yield* publishedUpdateId({
        requestId: payload.id,
        manifestId,
        isEmbedded: payload.isEmbedded ?? false,
      });

      // SECURITY GATE: when a signature is present, verify it against the
      // certificate over the EXACT manifest/directive body bytes before any
      // write. An unverifiable or wrong-alg (e.g. ECDSA) signed update is
      // rejected with BadRequest (→ 400) and is NEVER stored or served. Runs for
      // both the render+sign path and the file-input escape hatch (same fields).
      yield* verifySignedUpdate({
        signature: toDbNull(payload.signature),
        certificateChain: toDbNull(payload.certificateChain),
        manifestBody: toDbNull(payload.manifestBody),
        directiveBody: toDbNull(payload.directiveBody),
      });

      const project = yield* resolvePublishTarget(payload);
      yield* assertProjectOwnership(project.id);

      yield* assertAssetsExist(payload.assets);

      const branchId = yield* resolvePublishBranch({ projectId: project.id, updateId, payload });

      const coordinator = yield* UpdateCoordinator;
      const publish = coordinator.createUpdate({
        coordinatorName: branchId,
        payload: {
          // Absent on the unsigned path so the server generates one.
          ...(updateId === undefined ? {} : { id: updateId }),
          branchId,
          runtimeVersion: payload.runtimeVersion,
          platform: payload.platform,
          message: payload.message,
          metadataJson: JSON.stringify(payload.metadata),
          extraJson: payload.extra ? JSON.stringify(payload.extra) : null,
          groupId: payload.groupId,
          rolloutPercentage: payload.rolloutPercentage ?? 100,
          isRollback: payload.isRollback ?? false,
          signature: toDbNull(payload.signature),
          certificateChain: toDbNull(payload.certificateChain),
          manifestBody: toDbNull(payload.manifestBody),
          directiveBody: toDbNull(payload.directiveBody),
          fingerprintHash: toDbNull(payload.fingerprintHash),
          // Git provenance: persist the commit + dirty flag the CLI read at
          // publish time (mirrors EAS + the builds path). Sent ALWAYS when git
          // is readable; absent on a non-git project -> NULL commit, clean tree.
          gitCommit: toDbNull(payload.gitCommit),
          gitDirty: payload.gitDirty ?? false,
          assets: payload.assets,
          isEmbedded: payload.isEmbedded ?? false,
        },
      });
      const publishResult = yield* payload.isEmbedded && updateId !== undefined
        ? replacingBaseline(
            {
              baseline: { ...payload, projectId: project.id, id: updateId },
              launchHash: payload.assets.find((asset) => asset.isLaunch)?.hash,
            },
            publish,
          )
        : publish;
      if (!publishResult.ok) {
        return yield* new Conflict({ message: publishResult.message });
      }
      const publishedUpdate = publishResult.value;

      const result = toApiUpdate(publishedUpdate);

      yield* logAudit({
        action: "update.create",
        resourceType: "update",
        resourceId: result.id,
        projectId: project.id,
        metadata: { branchId: result.branchId, platform: payload.platform },
      });

      return result;
    }),
  );

const updateRolloutPercentage = (id: string, percentage: number) =>
  Effect.gen(function* () {
    const updateRepo = yield* UpdateRepo;
    const update = yield* updateRepo.findById({ id });

    const branch = yield* BranchRepo.use((repo) => repo.findById({ id: update.branchId }));
    yield* assertProjectOwnership(branch.projectId, "Update");
    yield* assertBranchWriteAccess("rollout", "update", branch);

    const { updated, newerLiveId, newerId } = yield* updateRepo.updateRollout({
      id,
      branchId: branch.id,
      percentage,
    });
    if (!updated) {
      return yield* new Conflict({ message: rolloutRefusal({ update, newerLiveId, newerId }) });
    }

    yield* logAudit({
      action: "update.rollout",
      resourceType: "update",
      resourceId: id,
      projectId: branch.projectId,
      metadata: { from: update.rolloutPercentage, to: percentage },
    });

    return toApiUpdate({ ...update, rolloutPercentage: percentage });
  });

export const UpdatesGroupLive = HttpApiBuilder.group(ManagementApi, "updates", (handlers) =>
  handlers
    .handle("create", handleCreateUpdate)
    .handle("list", ({ query }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          yield* assertProjectOwnership(query.projectId);
          yield* assertAccess("update", "read", { kind: "project", projectId: query.projectId });

          const repo = yield* UpdateRepo;
          const { page, limit, offset } = parsePagination(query);
          const { sort, order } = parseUpdateSort(query.sort);

          const { items, total } = yield* repo.findByProject({
            projectId: query.projectId,
            ...(query.branchId?.length ? { branchId: query.branchId } : {}),
            ...(query.platform ? { platform: query.platform } : {}),
            ...(query.runtimeVersion ? { runtimeVersion: query.runtimeVersion } : {}),
            ...(query.fingerprintHash ? { fingerprintHash: query.fingerprintHash } : {}),
            ...(query.query ? { query: query.query } : {}),
            ...(query.isEmbedded === undefined ? {} : { isEmbedded: query.isEmbedded }),
            sort,
            order,
            limit,
            offset,
          });

          return { items: items.map(toApiUpdate), total, page, limit };
        }),
      ),
    )
    .handle("listPatchBases", ({ query }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          yield* assertProjectOwnership(query.projectId);

          const branchId = yield* resolvePatchBaseBranchId({
            projectId: query.projectId,
            branchId: query.branchId,
            channel: query.channel,
          });

          // Read gate at the patch-base branch's environment (its NAME), so an
          // environment-scoped grant works; project-wide `update:read` still
          // covers it by prefix.
          const branchRepo = yield* BranchRepo;
          const branch = yield* branchRepo.findById({ id: branchId });
          if (branch.projectId !== query.projectId) {
            return yield* new NotFound({ message: "Branch not found" });
          }
          yield* assertAccess("update", "read", {
            kind: "environment",
            projectId: query.projectId,
            environment: branch.name,
          });

          const repo = yield* UpdateRepo;
          const rows = yield* repo.listPatchBases({
            projectId: query.projectId,
            branchId,
            runtimeVersion: query.runtimeVersion,
            platform: query.platform,
            limit: clampPatchBaseLimit(query.limit),
          });
          return rows.map(toApiPatchBaseCandidate);
        }),
      ),
    )
    .handle("get", ({ params }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          const updateRepo = yield* UpdateRepo;
          const update = yield* updateRepo.findById({ id: params.id });
          const branchRepo = yield* BranchRepo;
          const branch = yield* branchRepo.findById({ id: update.branchId });
          yield* assertProjectOwnership(branch.projectId, "Update");
          yield* assertAccess("update", "read", {
            kind: "environment",
            projectId: branch.projectId,
            environment: branch.name,
          });
          return toApiUpdate(update);
        }),
      ),
    )
    .handle("getGroup", ({ params }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          const updates = yield* findUpdateGroup(params.groupId);
          yield* assertUpdatesAccess(updates, "read");
          return { items: updates.map(toApiUpdate) };
        }),
      ),
    )
    .handle("listAssets", ({ params }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          const updateRepo = yield* UpdateRepo;
          const update = yield* updateRepo.findById({ id: params.id });
          const branchRepo = yield* BranchRepo;
          const branch = yield* branchRepo.findById({ id: update.branchId });
          yield* assertProjectOwnership(branch.projectId, "Update");
          yield* assertAccess("update", "read", {
            kind: "environment",
            projectId: branch.projectId,
            environment: branch.name,
          });
          const assets = yield* updateRepo.findAssetsByUpdateId({ updateId: params.id });
          return assets.map((asset) => ({
            hash: asset.hash,
            key: asset.key,
            isLaunch: asset.isLaunch,
            contentChecksum: toDbNull(asset.contentChecksum),
          }));
        }),
      ),
    )
    .handle("deleteGroup", handleDeleteGroup)
    .handle("republish", ({ payload }) =>
      toApiWriteEffect(
        Effect.gen(function* () {
          const source = yield* resolveRepublishSource({ payload });
          const destination = yield* resolveRepublishDestination({
            payload,
            projectId: source.projectId,
          });

          const republishUpdates = yield* prepareRepublishUpdates({
            payload,
            projectId: source.projectId,
            sourceUpdates: source.sourceUpdates,
          });
          const coordinator = yield* UpdateCoordinator;
          const publishResult = yield* coordinator.republishUpdate({
            coordinatorName: destination.branchId,
            payload: {
              branchId: destination.branchId,
              message: toDbNull(payload.message),
              rolloutPercentage: payload.rolloutPercentage ?? 100,
              updates: republishUpdates,
            },
          });
          if (!publishResult.ok) {
            return yield* new Conflict({ message: publishResult.message });
          }

          const result = {
            updates: publishResult.value.map(toApiUpdate),
          };

          yield* Effect.forEach(
            result.updates,
            (update) =>
              logAudit({
                action: "update.promote",
                resourceType: "update",
                resourceId: update.id,
                projectId: source.projectId,
                metadata: destination.auditMetadata,
              }),
            { concurrency: "unbounded" },
          );

          return result;
        }),
      ),
    )
    .handle("editRollout", ({ params, payload }) =>
      toApiWriteEffect(updateRolloutPercentage(params.id, payload.percentage)),
    )
    .handle("completeRollout", ({ params }) =>
      toApiWriteEffect(updateRolloutPercentage(params.id, 100)),
    )
    .handle("revertRollout", ({ params }) =>
      toApiWriteEffect(updateRolloutPercentage(params.id, 0)),
    )
    .handle("reserveSourcemap", handleReserveSourcemap)
    .handle("completeSourcemap", handleCompleteSourcemap)
    .handle("getSourcemap", handleGetSourcemap)
    .handle("getSourcemapDownload", handleGetSourcemapDownload),
);
