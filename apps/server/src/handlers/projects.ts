import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";
import { assertOrgOwnership } from "../auth/ownership";
import { assertPermission } from "../auth/permissions";
import { assertAccess } from "../auth/policy";
import { AssetStorage } from "../cloudflare/asset-storage";
import { BuildRuntime } from "../cloudflare/build-runtime";
import { cloudflareEnv } from "../cloudflare/context";
import { createDirectUploadHeaders } from "../cloudflare/signed-url";
import { PURGE_REPEAT_AFTER_MS, WorkersCache } from "../cloudflare/workers-cache";
import { projectCacheTag } from "../domain/cache-tags";
import { BadRequest, Forbidden } from "../errors";
import { toApiProject } from "../http/to-api";
import { toApiBadRequestReadEffect, toApiCrudEffect } from "../http/to-api-effect";
import { parsePagination } from "../lib/pagination";
import { BranchRepo } from "../repositories/branches";
import { ChannelRepo } from "../repositories/channels";
import { ProjectMemberRepo } from "../repositories/project-members";
import { ProjectRepo } from "../repositories/projects";
import { LOGO_UPLOAD_EXPIRY_SECONDS, logoRejectionReason } from "./logo-helpers";
import { reconcileVaultAccess } from "./reconcile-vault-access";

import type { BuildRuntimeService } from "../cloudflare/build-runtime";
import type { ProjectSortKey, ProjectSortOrder } from "../repositories/projects";

// The three built-in environments. Each new project is seeded one branch + one
// channel per name, flagged built-in so they cannot be renamed or deleted (their
// operational actions stay available). Mirrors the built-in environment entity.
const DEFAULT_ENVIRONMENT_NAMES = ["development", "preview", "production"] as const;

// Project logos live in the assets bucket under a fixed per-project key, served
// publicly via the asset CDN.
const logoR2Key = (projectId: string): string => `logos/${projectId}`;

// Load + authorize a project for a logo write. Shared preamble of the three logo
// handlers; returns the project so callers can echo it back with the new state.
const loadProjectForLogoWrite = (id: string) =>
  Effect.gen(function* () {
    const repo = yield* ProjectRepo;
    const project = yield* repo.findById({ id });
    yield* assertOrgOwnership(project.organizationId);
    yield* assertAccess("project", "update", { kind: "project", projectId: id });
    return project;
  });

const createLogoUploadUrlEffect = (id: string, contentType: string) =>
  toApiCrudEffect(
    Effect.gen(function* () {
      yield* loadProjectForLogoWrite(id);

      const storage = yield* AssetStorage;
      // Build the key server-side — never trust a client-sent key — and sign the
      // content type so the direct upload must declare the same image type.
      const key = logoR2Key(id);
      const uploadUrl = yield* storage.createUploadUrl({
        key,
        contentType,
        expiresIn: LOGO_UPLOAD_EXPIRY_SECONDS,
      });
      const uploadExpiresAt = new Date(
        Date.now() + LOGO_UPLOAD_EXPIRY_SECONDS * 1000,
      ).toISOString();

      return {
        key,
        uploadUrl,
        uploadExpiresAt,
        uploadHeaders: createDirectUploadHeaders({ contentType }),
      };
    }),
  );

const setLogoEffect = (id: string) =>
  toApiBadRequestReadEffect(
    Effect.gen(function* () {
      const project = yield* loadProjectForLogoWrite(id);

      const storage = yield* AssetStorage;
      const key = logoR2Key(id);
      const stored = yield* storage.headObject({ key });
      if (!stored) {
        return yield* new BadRequest({
          message: "Logo upload not found; upload the image before finalizing",
        });
      }

      // The presigned PUT can't cap its own size or fully constrain its type;
      // enforce both here and drop a rejected object so it can't be served.
      const rejection = logoRejectionReason({
        size: stored.size,
        contentType: stored.contentType,
      });
      if (rejection !== null) {
        yield* storage.deleteObjects({ keys: [key] });
        return yield* new BadRequest({ message: rejection });
      }

      const env = yield* cloudflareEnv;
      // Cache-bust the public URL by the object's etag: replacing the logo yields
      // new bytes → new etag → new URL, while the R2 key stays fixed (no orphans).
      const version = encodeURIComponent(stored.etag ?? crypto.randomUUID());
      const logoUrl = `${env.ASSET_CDN_URL}/${key}?v=${version}`;
      const repo = yield* ProjectRepo;
      yield* repo.updateLogoUrl({ id, logoUrl });

      yield* logAudit({
        action: "project.logo.update",
        resourceType: "project",
        resourceId: id,
        projectId: id,
      });

      return toApiProject({ ...project, logoUrl });
    }),
  );

// Delete every object under one R2 prefix. Recursive rather than a v3
// `Effect.iterate` loop: the delete invalidates the list cursor, so each round
// re-lists from the start of the prefix until a page comes back untruncated.
const purgePrefix = (runtime: BuildRuntimeService, prefix: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const listed = yield* runtime.listObjects({ prefix });
    yield* runtime.deleteObjects({ keys: listed.objects.map((object) => object.key) });
    if (listed.truncated) {
      yield* purgePrefix(runtime, prefix);
    }
  });

// The private builds bucket holds per-project objects whose D1 rows cascade
// away with the project (build artifacts + debug symbols under builds/…,
// update sourcemaps under sourcemaps/…). Their keys embed org + project ids,
// so sweep the two prefixes BEFORE the row delete — afterwards no remaining
// GC can rediscover them and the objects would leak forever.
const purgeProjectBuildStorage = (organizationId: string, projectId: string) =>
  Effect.gen(function* () {
    const runtime = yield* BuildRuntime;
    yield* Effect.forEach(
      [`builds/${organizationId}/${projectId}/`, `sourcemaps/${organizationId}/${projectId}/`],
      // Deleting invalidates list cursors, so re-list from the start of the
      // prefix each round until a non-truncated page is reached.
      (prefix) => purgePrefix(runtime, prefix),
      { concurrency: 1 },
    );
  });

const removeLogoEffect = (id: string) =>
  toApiCrudEffect(
    Effect.gen(function* () {
      const project = yield* loadProjectForLogoWrite(id);

      const storage = yield* AssetStorage;
      yield* storage.deleteObjects({ keys: [logoR2Key(id)] });
      const repo = yield* ProjectRepo;
      yield* repo.updateLogoUrl({ id, logoUrl: null });

      yield* logAudit({
        action: "project.logo.remove",
        resourceType: "project",
        resourceId: id,
        projectId: id,
      });

      return toApiProject({ ...project, logoUrl: null });
    }),
  );

const deleteProjectEffect = (id: string) =>
  toApiCrudEffect(
    Effect.gen(function* () {
      const projectRepo = yield* ProjectRepo;
      const project = yield* projectRepo.findById({ id });
      yield* assertOrgOwnership(project.organizationId);
      yield* assertAccess("project", "delete", { kind: "project", projectId: id });
      yield* purgeProjectBuildStorage(project.organizationId, id);
      const storage = yield* AssetStorage;
      yield* storage.deleteObjects({ keys: [logoR2Key(id)] });
      yield* projectRepo.delete({ id });

      // The repo delete cascades every update row away, but Workers Cache
      // (in front of the Worker) still holds the project's full bundles by
      // URL until TTL — the project tag evicts them all in one call.
      const workersCache = yield* WorkersCache;
      yield* workersCache.purgeTags([projectCacheTag(id)], {
        repeatAfterMs: PURGE_REPEAT_AFTER_MS,
      });

      yield* logAudit({
        action: "project.delete",
        resourceType: "project",
        resourceId: id,
        projectId: id,
      });

      // The delete cascades project_member rows, which can strip a member's
      // vault participation (≥ developer on SOME project) — reconcile the
      // recipient set (never fails the delete).
      yield* reconcileVaultAccess({
        organizationId: project.organizationId,
        reason: `project-delete:${id}`,
      });

      return { deleted: 1 };
    }),
  );

const parseProjectSort = (
  value: string | undefined = "-lastActivityAt",
): { readonly sort: ProjectSortKey; readonly order: ProjectSortOrder } => {
  const order: ProjectSortOrder = value.startsWith("-") ? "desc" : "asc";
  const column = value.startsWith("-") ? value.slice(1) : value;
  switch (column) {
    case "name":
    case "lastActivityAt":
    case "createdAt":
    case "branchCount":
    case "channelCount":
    case "updateCount": {
      return { sort: column, order };
    }
    default: {
      return { sort: "lastActivityAt", order: "desc" };
    }
  }
};

export const ProjectsGroupLive = HttpApiBuilder.group(ManagementApi, "projects", (handlers) =>
  handlers
    .handle("create", ({ payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertPermission("project", "create");
          const ctx = yield* CurrentActor;
          // Robots are project-scoped tokens (GITLAB-RBAC-SPEC §1b, v2):
          // creating NEW projects is a human/org action — a per-project CI
          // credential must not be able to widen its own footprint.
          if (ctx.source === "robot") {
            return yield* new Forbidden({
              message: "Robot accounts are project-scoped and cannot create projects",
            });
          }
          const repo = yield* ProjectRepo;
          const branchRepo = yield* BranchRepo;
          const channelRepo = yield* ChannelRepo;
          const id = crypto.randomUUID();
          const now = new Date().toISOString();

          yield* repo.insert({
            id,
            organizationId: ctx.organizationId,
            name: payload.name,
            slug: payload.slug,
            createdAt: now,
          });

          // The creator becomes the project's maintainer (GITLAB-RBAC-SPEC
          // §2a-1). Owner/admin are implicit maintainers everywhere; the row
          // is written for plain members so a member-created project is
          // immediately administrable by its creator. (Robots were refused
          // above — they never create projects.)
          if (ctx.memberId !== null && ctx.orgRole === "member") {
            const projectMembers = yield* ProjectMemberRepo;
            yield* projectMembers.upsert({
              id: crypto.randomUUID(),
              organizationId: ctx.organizationId,
              projectId: id,
              principalType: "member",
              principalId: ctx.memberId,
              role: "maintainer",
              now,
            });
          }

          yield* logAudit({
            action: "project.create",
            resourceType: "project",
            resourceId: id,
            projectId: id,
            metadata: { name: payload.name, slug: payload.slug },
          });

          yield* Effect.forEach(
            DEFAULT_ENVIRONMENT_NAMES,
            (envName) =>
              Effect.gen(function* () {
                const branchId = crypto.randomUUID();
                yield* branchRepo.insert({
                  id: branchId,
                  projectId: id,
                  name: envName,
                  isBuiltin: true,
                  createdAt: now,
                });
                yield* logAudit({
                  action: "branch.create",
                  resourceType: "branch",
                  resourceId: branchId,
                  projectId: id,
                  metadata: { name: envName, projectId: id },
                });

                const channel = yield* channelRepo.insert({
                  projectId: id,
                  name: envName,
                  branchId,
                  isBuiltin: true,
                });
                yield* logAudit({
                  action: "channel.create",
                  resourceType: "channel",
                  resourceId: channel.id,
                  projectId: id,
                  metadata: { name: envName, projectId: id },
                });
              }),
            { concurrency: 1 },
          );

          return toApiProject({
            id,
            organizationId: ctx.organizationId,
            name: payload.name,
            slug: payload.slug,
            createdAt: now,
            lastActivityAt: now,
            archivedAt: null,
            logoUrl: null,
            branchCount: DEFAULT_ENVIRONMENT_NAMES.length,
            channelCount: DEFAULT_ENVIRONMENT_NAMES.length,
            updateCount: 0,
          });
        }),
      ),
    )
    .handle("list", ({ query }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const ctx = yield* CurrentActor;
          const { page, limit, offset } = parsePagination(query);
          // GitLab-style visibility (GITLAB-RBAC-SPEC §1): owner/admin (and
          // superadmin) see every project; a plain member sees exactly the
          // projects they hold a membership row on. No rows → empty list.
          const seesAll = ctx.isOwner || ctx.isSuperadmin || ctx.orgRole === "admin";
          const memberProjectIds = Object.keys(ctx.projectRoles);
          if (!seesAll && memberProjectIds.length === 0) {
            return { items: [], total: 0, page, limit };
          }
          const idFilter = seesAll
            ? undefined
            : ({ mode: "include", ids: memberProjectIds } as const);

          const repo = yield* ProjectRepo;
          const { sort, order } = parseProjectSort(query.sort);
          const { items, total } = yield* repo.findByOrg({
            organizationId: ctx.organizationId,
            ...(query.query ? { query: query.query } : {}),
            ...(query.status ? { status: query.status } : {}),
            ...(idFilter ? { idFilter } : {}),
            sort,
            order,
            limit,
            offset,
          });

          return { items: items.map(toApiProject), total, page, limit };
        }),
      ),
    )
    .handle("get", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ProjectRepo;
          const project = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(project.organizationId);
          yield* assertAccess("project", "read", { kind: "project", projectId: params.id });
          return toApiProject(project);
        }),
      ),
    )
    .handle("getBySlug", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const ctx = yield* CurrentActor;
          const repo = yield* ProjectRepo;
          const project = yield* repo.findBySlug({
            organizationId: ctx.organizationId,
            slug: params.slug,
          });
          yield* assertOrgOwnership(project.organizationId);
          yield* assertAccess("project", "read", { kind: "project", projectId: project.id });
          return toApiProject(project);
        }),
      ),
    )
    .handle("rename", ({ params, payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ProjectRepo;
          const project = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(project.organizationId);
          yield* assertAccess("project", "update", { kind: "project", projectId: params.id });
          yield* repo.updateName({ id: params.id, name: payload.name });

          yield* logAudit({
            action: "project.rename",
            resourceType: "project",
            resourceId: params.id,
            projectId: params.id,
            metadata: { name: payload.name },
          });

          return toApiProject({ ...project, name: payload.name });
        }),
      ),
    )
    .handle("createLogoUploadUrl", ({ params, payload }) =>
      createLogoUploadUrlEffect(params.id, payload.contentType),
    )
    .handle("setLogo", ({ params }) => setLogoEffect(params.id))
    .handle("removeLogo", ({ params }) => removeLogoEffect(params.id))
    .handle("delete", ({ params }) => deleteProjectEffect(params.id))
    .handle("archive", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ProjectRepo;
          const project = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(project.organizationId);
          // `allowArchived` so re-archiving an already-archived project is not
          // self-blocked by the read-only guard; it stays the archive-state gate.
          yield* assertAccess(
            "project",
            "update",
            { kind: "project", projectId: params.id },
            { allowArchived: true },
          );

          // Idempotent: keep the original timestamp if already archived.
          const archivedAt = project.archivedAt ?? new Date().toISOString();
          if (project.archivedAt === null) {
            yield* repo.setArchived({ id: params.id, archivedAt });
            yield* logAudit({
              action: "project.archive",
              resourceType: "project",
              resourceId: params.id,
              projectId: params.id,
            });
          }

          return toApiProject({ ...project, archivedAt });
        }),
      ),
    )
    .handle("unarchive", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* ProjectRepo;
          const project = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(project.organizationId);
          yield* assertAccess(
            "project",
            "update",
            { kind: "project", projectId: params.id },
            { allowArchived: true },
          );

          if (project.archivedAt !== null) {
            yield* repo.setArchived({ id: params.id, archivedAt: null });
            yield* logAudit({
              action: "project.unarchive",
              resourceType: "project",
              resourceId: params.id,
              projectId: params.id,
            });
          }

          return toApiProject({ ...project, archivedAt: null });
        }),
      ),
    ),
);
