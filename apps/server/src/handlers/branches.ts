import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { logAudit } from "../audit/logger";
import { assertProjectOwnership } from "../auth/ownership";
import { assertAccess } from "../auth/policy";
import { PURGE_REPEAT_AFTER_MS, WorkersCache } from "../cloudflare/workers-cache";
import { projectCacheTag } from "../domain/cache-tags";
import { Conflict } from "../errors";
import { toApiBranch } from "../http/to-api";
import { toApiCrudEffect } from "../http/to-api-effect";
import { parsePagination } from "../lib/pagination";
import { BranchRepo } from "../repositories/branches";
import { ProjectRepo } from "../repositories/projects";

import type { BranchSortKey, BranchSortOrder } from "../repositories/branches";

const parseBranchSort = (
  value: string | undefined = "-createdAt",
): { readonly sort: BranchSortKey; readonly order: BranchSortOrder } => {
  const order: BranchSortOrder = value.startsWith("-") ? "desc" : "asc";
  const column = value.startsWith("-") ? value.slice(1) : value;
  switch (column) {
    case "name":
    case "createdAt":
    case "updateCount": {
      return { sort: column, order };
    }
    default: {
      return { sort: "createdAt", order: "desc" };
    }
  }
};

export const BranchesGroupLive = HttpApiBuilder.group(ManagementApi, "branches", (handlers) =>
  handlers
    .handle("create", ({ payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertProjectOwnership(payload.projectId);
          yield* assertAccess("branch", "create", {
            kind: "project",
            projectId: payload.projectId,
          });
          const repo = yield* BranchRepo;
          const projectRepo = yield* ProjectRepo;
          const id = crypto.randomUUID();
          const now = new Date().toISOString();

          // A branch is born empty: nothing published to it, no channel yet
          // pointed at it.
          const branch = {
            id,
            projectId: payload.projectId,
            name: payload.name,
            isBuiltin: false,
            createdAt: now,
            updateCount: 0,
            channelNames: [],
            latestUpdateAt: null,
          };

          yield* repo.insert(branch);
          yield* projectRepo.bumpLastActivity({ projectId: payload.projectId, at: now });

          yield* logAudit({
            action: "branch.create",
            resourceType: "branch",
            resourceId: branch.id,
            projectId: payload.projectId,
            metadata: { name: payload.name, projectId: payload.projectId },
          });

          return toApiBranch(branch);
        }),
      ),
    )
    .handle("list", ({ query }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertProjectOwnership(query.projectId);
          const repo = yield* BranchRepo;
          const { page, limit, offset } = parsePagination(query);
          const { sort, order } = parseBranchSort(query.sort);

          const { items, total } = yield* repo.findByProject({
            projectId: query.projectId,
            ...(query.query ? { query: query.query } : {}),
            sort,
            order,
            limit,
            offset,
          });

          // Roles are project-wide (GITLAB-RBAC-SPEC §1): the branch:read gate
          // above already admitted the caller to the whole project, so every
          // branch is visible — no per-environment filtering.
          const visible = items;

          return {
            items: visible.map(toApiBranch),
            total,
            page,
            limit,
          };
        }),
      ),
    )
    .handle("get", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* BranchRepo;
          const branch = yield* repo.findById({ id: params.id });
          yield* assertProjectOwnership(branch.projectId);
          yield* assertAccess("branch", "read", {
            kind: "environment",
            projectId: branch.projectId,
            environment: branch.name,
          });
          return toApiBranch(branch);
        }),
      ),
    )
    .handle("rename", ({ params, payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* BranchRepo;
          const branch = yield* repo.findById({ id: params.id });
          yield* assertProjectOwnership(branch.projectId);
          yield* assertAccess("branch", "update", {
            kind: "environment",
            projectId: branch.projectId,
            environment: branch.name,
          });
          if (branch.isBuiltin) {
            return yield* new Conflict({
              message: `Built-in branch "${branch.name}" cannot be renamed`,
            });
          }
          yield* repo.updateName({ id: params.id, name: payload.name });

          yield* logAudit({
            action: "branch.rename",
            resourceType: "branch",
            resourceId: params.id,
            projectId: branch.projectId,
            metadata: { name: payload.name },
          });

          return toApiBranch({ ...branch, name: payload.name });
        }),
      ),
    )
    .handle("delete", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const branchRepo = yield* BranchRepo;
          const branch = yield* branchRepo.findById({ id: params.id });
          yield* assertProjectOwnership(branch.projectId);
          yield* assertAccess("branch", "delete", {
            kind: "environment",
            projectId: branch.projectId,
            environment: branch.name,
          });
          if (branch.isBuiltin) {
            return yield* new Conflict({
              message: `Built-in branch "${branch.name}" cannot be deleted`,
            });
          }
          yield* branchRepo.delete({ id: params.id });

          // The repo delete cascades the branch's update rows away, so their
          // per-update cache tags can no longer be enumerated (and a large
          // branch could exceed a purge call's tag budget). Purge the project
          // tag instead: sibling branches' bundles are immutable and simply
          // re-cache from R2 on their next request.
          const workersCache = yield* WorkersCache;
          yield* workersCache.purgeTags([projectCacheTag(branch.projectId)], {
            repeatAfterMs: PURGE_REPEAT_AFTER_MS,
          });

          yield* logAudit({
            action: "branch.delete",
            resourceType: "branch",
            resourceId: params.id,
            projectId: branch.projectId,
          });

          return { deleted: 1 };
        }),
      ),
    ),
);
