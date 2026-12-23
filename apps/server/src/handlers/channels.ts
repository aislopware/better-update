import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { logAudit } from "../audit/logger";
import { assertProjectOwnership } from "../auth/ownership";
import { assertAccess } from "../auth/policy";
import {
  buildBranchMapping,
  extractNewBranchId,
  extractReachableBranchIds,
  updateBranchMappingPercentage,
} from "../domain/branch-mapping";
import { Conflict, NotFound } from "../errors";
import { toApiBuild, toApiChannel } from "../http/to-api";
import { toApiCrudEffect } from "../http/to-api-effect";
import { parsePagination } from "../lib/pagination";
import { BranchRepo } from "../repositories/branches";
import { BuildRepo } from "../repositories/builds";
import { ChannelRepo } from "../repositories/channels";
import { ProjectRepo } from "../repositories/projects";

import type { Action, ChannelModel } from "../models";
import type { ChannelSortKey, ChannelSortOrder } from "../repositories/channels";

const parseChannelSort = (
  value: string | undefined = "-createdAt",
): { readonly sort: ChannelSortKey; readonly order: ChannelSortOrder } => {
  const order: ChannelSortOrder = value.startsWith("-") ? "desc" : "asc";
  const column = value.startsWith("-") ? value.slice(1) : value;
  switch (column) {
    case "name":
    case "createdAt": {
      return { sort: column, order };
    }
    default: {
      return { sort: "createdAt", order: "desc" };
    }
  }
};

// Builds compatible with the channel, server-filtered with an exact total.
// Top-level (not inline in the group closure) to keep the group function under
// the line budget.
const listCompatibleBuildsForChannel = (
  id: string,
  urlParams: { readonly page?: number | undefined; readonly limit?: number | undefined },
) =>
  Effect.gen(function* () {
    const repo = yield* ChannelRepo;
    const channel = yield* repo.findById({ id });
    yield* assertProjectOwnership(channel.projectId, "Channel");
    // The answer holds builds, so it needs read access to both resources.
    yield* assertAccess("channel", "read", { kind: "project", projectId: channel.projectId });
    yield* assertAccess("build", "read", { kind: "project", projectId: channel.projectId });

    const { page, limit, offset } = parsePagination(urlParams);
    // During a rollout both mapped branches serve updates, so builds matching
    // either count as compatible — mirrors the matrix's reachable-branch union
    // (default branch_id always included).
    const branchIds =
      channel.branchMappingJson === null
        ? [channel.branchId]
        : [...new Set([channel.branchId, ...extractReachableBranchIds(channel.branchMappingJson)])];

    const buildRepo = yield* BuildRepo;
    const { items, total } = yield* buildRepo.listCompatibleWithBranches({
      projectId: channel.projectId,
      branchIds,
      limit,
      offset,
    });

    return { items: items.map(toApiBuild), total, page, limit };
  });

// Load a channel and run the ownership + access gates for a write on it. The
// channel NAME is its environment segment, so per-environment grants + the
// protected-env guard apply.
const gateChannelWrite = (id: string, resource: "channel" | "rollout", action: Action) =>
  Effect.gen(function* () {
    const repo = yield* ChannelRepo;
    const channel = yield* repo.findById({ id });
    yield* assertProjectOwnership(channel.projectId, "Channel");
    yield* assertAccess(resource, action, {
      kind: resource,
      projectId: channel.projectId,
      environment: channel.name,
      channelId: id,
    });
    return channel;
  });

const gateActiveRollout = (id: string) =>
  Effect.gen(function* () {
    const { branchMappingJson, ...channel } = yield* gateChannelWrite(id, "rollout", "update");
    if (branchMappingJson === null) {
      return yield* new NotFound({ message: "No active rollout" });
    }
    return { ...channel, branchMappingJson };
  });

// Record a change to what a channel serves, after it was written.
const auditChannel = (
  channel: Pick<ChannelModel, "id" | "name" | "projectId">,
  action: string,
  metadata?: Record<string, unknown>,
) =>
  logAudit({
    action,
    resourceType: "channel",
    resourceId: channel.id,
    projectId: channel.projectId,
    metadata: { name: channel.name, ...metadata },
  });

const setChannelPaused = (id: string, isPaused: boolean) =>
  Effect.gen(function* () {
    const repo = yield* ChannelRepo;
    const channel = yield* gateChannelWrite(id, "channel", "update");
    yield* repo.setPaused({ id, isPaused });
    yield* auditChannel(channel, isPaused ? "channel.pause" : "channel.resume");
    return toApiChannel({ ...channel, isPaused });
  });

export const ChannelsGroupLive = HttpApiBuilder.group(ManagementApi, "channels", (handlers) =>
  handlers
    .handle("create", ({ payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertProjectOwnership(payload.projectId);
          // Env-scoped create gate: the channel's NAME is its environment
          // segment, so per-environment grants + the protected-env guard apply.
          yield* assertAccess("channel", "create", {
            kind: "environment",
            projectId: payload.projectId,
            environment: payload.name,
          });

          const branchRepo = yield* BranchRepo;
          const branch = yield* branchRepo.findById({ id: payload.branchId });
          if (branch.projectId !== payload.projectId) {
            return yield* new NotFound({ message: "Branch not found" });
          }

          const repo = yield* ChannelRepo;
          const projectRepo = yield* ProjectRepo;
          const inserted = yield* repo.insert({
            projectId: payload.projectId,
            name: payload.name,
            branchId: payload.branchId,
          });
          // insert() returns the raw row shape; the branch was just loaded for
          // validation, so attach its name instead of re-reading.
          const channel = { ...inserted, branchName: branch.name };
          yield* projectRepo.bumpLastActivity({
            projectId: payload.projectId,
            at: new Date().toISOString(),
          });

          yield* auditChannel(channel, "channel.create", { projectId: payload.projectId });

          return toApiChannel(channel);
        }),
      ),
    )
    .handle("list", ({ query }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertProjectOwnership(query.projectId);
          yield* assertAccess("channel", "read", { kind: "project", projectId: query.projectId });
          const repo = yield* ChannelRepo;
          const { page, limit, offset } = parsePagination(query);
          const { sort, order } = parseChannelSort(query.sort);

          const { items, total } = yield* repo.findByProject({
            projectId: query.projectId,
            ...(query.query ? { query: query.query } : {}),
            ...(query.branchId ? { branchId: query.branchId } : {}),
            sort,
            order,
            limit,
            offset,
          });

          return { items: items.map(toApiChannel), total, page, limit };
        }),
      ),
    )
    .handle("get", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ChannelRepo;
          const channel = yield* repo.findById({ id: params.id });
          yield* assertProjectOwnership(channel.projectId, "Channel");
          yield* assertAccess("channel", "read", { kind: "project", projectId: channel.projectId });
          return toApiChannel(channel);
        }),
      ),
    )
    .handle("listCompatibleBuilds", ({ params, query }) =>
      toApiCrudEffect(listCompatibleBuildsForChannel(params.id, query)),
    )
    .handle("update", ({ params, payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ChannelRepo;
          const channel = yield* gateChannelWrite(params.id, "channel", "update");

          if (channel.branchMappingJson !== null) {
            return yield* new Conflict({ message: "Cannot relink while a rollout is active" });
          }

          const branchRepo = yield* BranchRepo;
          const branch = yield* branchRepo.findById({ id: payload.branchId });
          if (branch.projectId !== channel.projectId) {
            return yield* new NotFound({ message: "Branch not found" });
          }

          yield* repo.setRouting({
            current: channel,
            branchId: branch.id,
            branchMappingJson: null,
            newBranchId: branch.id,
          });

          yield* auditChannel(channel, "channel.update", { branchId: payload.branchId });

          return toApiChannel({ ...channel, branchId: payload.branchId, branchName: branch.name });
        }),
      ),
    )
    .handle("pause", ({ params }) => toApiCrudEffect(setChannelPaused(params.id, true)))
    .handle("resume", ({ params }) => toApiCrudEffect(setChannelPaused(params.id, false)))
    .handle("createBranchRollout", ({ params, payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ChannelRepo;
          const channel = yield* gateChannelWrite(params.id, "rollout", "create");

          if (channel.branchMappingJson !== null) {
            return yield* new Conflict({ message: "Rollout already active" });
          }
          if (payload.newBranchId === channel.branchId) {
            return yield* new Conflict({ message: "Cannot rollout to the current branch" });
          }

          const branchRepo = yield* BranchRepo;
          const branch = yield* branchRepo.findById({ id: payload.newBranchId });
          if (branch.projectId !== channel.projectId) {
            return yield* new NotFound({ message: "Branch not found" });
          }

          const branchMappingJson = buildBranchMapping({
            newBranchId: payload.newBranchId,
            oldBranchId: channel.branchId,
            percentage: payload.percentage,
            salt: crypto.randomUUID(),
            runtimeVersion: payload.runtimeVersion,
          });
          yield* repo.setRouting({
            current: channel,
            branchId: channel.branchId,
            branchMappingJson,
            newBranchId: branch.id,
          });
          yield* auditChannel(channel, "channel.rollout_create", {
            branchId: channel.branchId,
            newBranchId: branch.id,
            percentage: payload.percentage,
            ...(payload.runtimeVersion === undefined
              ? {}
              : { runtimeVersion: payload.runtimeVersion }),
          });
          return toApiChannel({
            ...channel,
            branchMappingJson,
            rolloutTargetBranchName: branch.name,
          });
        }),
      ),
    )
    .handle("updateBranchRollout", ({ params, payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ChannelRepo;
          const channel = yield* gateActiveRollout(params.id);
          const branchMappingJson = updateBranchMappingPercentage(
            channel.branchMappingJson,
            payload.percentage,
          );
          yield* repo.setRouting({
            current: channel,
            branchId: channel.branchId,
            branchMappingJson,
          });
          yield* auditChannel(channel, "channel.rollout_update", {
            branchId: channel.branchId,
            newBranchId: extractNewBranchId(channel.branchMappingJson),
            percentage: payload.percentage,
          });
          return toApiChannel({ ...channel, branchMappingJson });
        }),
      ),
    )
    .handle("completeBranchRollout", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ChannelRepo;
          const channel = yield* gateActiveRollout(params.id);
          const newBranchId = extractNewBranchId(channel.branchMappingJson);
          if (newBranchId === null) {
            return yield* new NotFound({ message: "Branch mapping is empty" });
          }
          yield* repo.setRouting({
            current: channel,
            branchId: newBranchId,
            branchMappingJson: null,
            newBranchId,
          });
          yield* auditChannel(channel, "channel.rollout_complete", {
            branchId: channel.branchId,
            newBranchId,
          });
          // The rollout target becomes the linked branch, so its name moves too.
          return toApiChannel({
            ...channel,
            branchId: newBranchId,
            branchName: channel.rolloutTargetBranchName,
            branchMappingJson: null,
            rolloutTargetBranchName: undefined,
          });
        }),
      ),
    )
    .handle("revertBranchRollout", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ChannelRepo;
          const channel = yield* gateActiveRollout(params.id);
          yield* repo.setRouting({
            current: channel,
            branchId: channel.branchId,
            branchMappingJson: null,
          });
          yield* auditChannel(channel, "channel.rollout_revert", {
            branchId: channel.branchId,
            newBranchId: extractNewBranchId(channel.branchMappingJson),
          });
          return toApiChannel({
            ...channel,
            branchMappingJson: null,
            rolloutTargetBranchName: undefined,
          });
        }),
      ),
    )
    .handle("delete", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const channelRepo = yield* ChannelRepo;
          const channel = yield* gateChannelWrite(params.id, "channel", "delete");
          if (channel.isBuiltin) {
            return yield* new Conflict({
              message: `Built-in channel "${channel.name}" cannot be deleted`,
            });
          }
          yield* channelRepo.delete({ id: params.id });

          yield* auditChannel(channel, "channel.delete");

          return { deleted: 1 };
        }),
      ),
    ),
);
