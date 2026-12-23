import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import type { RobotAccount } from "@better-update/api";

import { ManagementApi } from "../api";
import { auditEntry, logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";
import { assertLiveSession } from "../auth/live-session";
import { assertAccess } from "../auth/policy";
import { effectiveProjectRole, projectRoleAtLeast } from "../auth/role-matrix";
import { NotFound } from "../errors";
import { toApiCrudEffect, toApiReadEffect } from "../http/to-api-effect";
import { ProjectRepo } from "../repositories/projects";
import { RobotAccountRepo } from "../repositories/robot-accounts";
import { auditDroppedMachineKeys } from "./audit-dropped-machine-keys";

import type { CurrentActor as CurrentActorModel } from "../models";
import type { RobotAccountModel } from "../repositories/robot-accounts";

const toRobotAccount = (model: RobotAccountModel): RobotAccount => ({
  id: model.id,
  organizationId: model.organizationId,
  name: model.name,
  bearerStart: model.bearerStart,
  userEncryptionKeyId: model.userEncryptionKeyId,
  projectId: model.projectId,
  role: model.role,
  createdAt: model.createdAt,
});

// A robot is project-scoped (GITLAB-RBAC-SPEC §1b, v2): managing it requires
// Maintainer+ on ITS project.
const assertRobotManageable = (target: RobotAccountModel) =>
  assertAccess("robotAccount", "update", { kind: "project", projectId: target.projectId });

const canSeeRobot = (ctx: CurrentActorModel, robot: RobotAccountModel): boolean =>
  projectRoleAtLeast(effectiveProjectRole(ctx, robot.projectId), "maintainer");

export const RobotAccountsGroupLive = HttpApiBuilder.group(
  ManagementApi,
  "robot-accounts",
  (handlers) =>
    handlers
      .handle("list", ({ query }) =>
        toApiReadEffect(
          Effect.gen(function* () {
            const ctx = yield* CurrentActor;
            const repo = yield* RobotAccountRepo;
            const accounts = yield* repo.list({
              organizationId: ctx.organizationId,
              projectId: query.projectId,
            });
            // Admin tier sees every robot; otherwise the list scopes to
            // projects the actor maintains — the same rank that could
            // rotate/revoke them.
            if (ctx.isSuperadmin || ctx.isOwner || ctx.orgRole === "admin") {
              return { items: accounts.map(toRobotAccount) };
            }
            const visible = accounts.filter((robot) => canSeeRobot(ctx, robot));
            return { items: visible.map(toRobotAccount) };
          }),
        ),
      )
      .handle("create", ({ payload }) =>
        toApiCrudEffect(
          Effect.gen(function* () {
            // Maintainer of the target project mints the robot (GitLab
            // project-access-token shape, spec §1b v2). The machine-kind key
            // row registered alongside is only a RECIPIENT IDENTITY — it can
            // decrypt nothing until a vault member (org admin) wraps the
            // vault key to it, so no vaultAccess gate is needed here.
            yield* assertAccess("robotAccount", "create", {
              kind: "project",
              projectId: payload.projectId,
            });
            yield* assertLiveSession;
            const ctx = yield* CurrentActor;

            // Cross-org project ids surface as NotFound (enumeration-safe).
            const project = yield* (yield* ProjectRepo).findById({ id: payload.projectId });
            if (project.organizationId !== ctx.organizationId) {
              return yield* new NotFound({ message: "Project not found" });
            }

            // The repo mints the machine-kind vault recipient and the robot row
            // in one atomic D1 batch — no orphaned recipient on partial failure.
            const repo = yield* RobotAccountRepo;
            const created = yield* repo.create({
              organizationId: ctx.organizationId,
              name: payload.name,
              projectId: payload.projectId,
              role: payload.role,
              publicKey: payload.publicKey,
              fingerprint: payload.fingerprint,
            });

            // Top-level projectId (not just metadata) so the entry shows on
            // the PROJECT audit log too — it filters on the project_id column.
            yield* logAudit({
              action: "robotAccount.create",
              resourceType: "robotAccount",
              resourceId: created.model.id,
              projectId: payload.projectId,
              metadata: {
                name: payload.name,
                fingerprint: payload.fingerprint,
                projectId: payload.projectId,
                role: payload.role,
              },
            });

            return {
              id: created.model.id,
              organizationId: created.model.organizationId,
              name: created.model.name,
              bearerStart: created.model.bearerStart,
              userEncryptionKeyId: created.model.userEncryptionKeyId,
              projectId: payload.projectId,
              role: payload.role,
              createdAt: created.model.createdAt,
              bearerSecret: created.bearerSecret,
            };
          }),
        ),
      )
      .handle("update", ({ params, payload }) =>
        toApiCrudEffect(
          Effect.gen(function* () {
            const ctx = yield* CurrentActor;
            const repo = yield* RobotAccountRepo;
            const target = yield* repo.findById({
              id: params.id,
              organizationId: ctx.organizationId,
            });
            // Rename/role change takes the same rank that could mint or rotate
            // it: Maintainer+ on ITS project. The role can only move within
            // the same single project (≤ maintainer), so a robot can never be
            // escalated past what its manager already holds.
            yield* assertRobotManageable(target);
            if (payload.name === undefined && payload.role === undefined) {
              return toRobotAccount(target);
            }
            if (payload.role !== undefined) {
              yield* assertLiveSession;
            }
            const updated = yield* repo.update({
              id: params.id,
              organizationId: ctx.organizationId,
              name: payload.name,
              role: payload.role,
            });
            yield* logAudit({
              action: "robotAccount.update",
              resourceType: "robotAccount",
              resourceId: params.id,
              projectId: target.projectId,
              metadata: {
                projectId: target.projectId,
                previousName: target.name,
                name: updated.name,
                previousRole: target.role,
                role: updated.role,
              },
            });
            return toRobotAccount(updated);
          }),
        ),
      )
      .handle("rotate", ({ params }) =>
        toApiReadEffect(
          Effect.gen(function* () {
            const ctx = yield* CurrentActor;
            const repo = yield* RobotAccountRepo;
            const target = yield* repo.findById({
              id: params.id,
              organizationId: ctx.organizationId,
            });
            // Rotating hands out the robot's NEW bearer — an identity
            // takeover — so it takes the same rank that could mint it:
            // Maintainer on its project. A robot can
            // never escalate this way: the rotated identity holds at most
            // maintainer on the same single project.
            yield* assertRobotManageable(target);
            yield* assertLiveSession;
            const rotated = yield* repo.rotateBearer({
              id: params.id,
              organizationId: ctx.organizationId,
            });
            yield* logAudit({
              action: "robotAccount.rotate",
              resourceType: "robotAccount",
              resourceId: params.id,
              projectId: target.projectId,
            });
            return { bearerSecret: rotated.bearerSecret };
          }),
        ),
      )
      .handle("revoke", ({ params }) =>
        toApiReadEffect(
          Effect.gen(function* () {
            const ctx = yield* CurrentActor;
            const repo = yield* RobotAccountRepo;
            const target = yield* repo.findById({
              id: params.id,
              organizationId: ctx.organizationId,
            });
            yield* assertRobotManageable(target);
            const revoked = yield* repo.revoke({
              id: params.id,
              organizationId: ctx.organizationId,
              audit: yield* auditEntry({
                action: "robotAccount.delete",
                resourceType: "robotAccount",
                resourceId: params.id,
                projectId: target.projectId,
              }),
            });
            if (!revoked.deleted) {
              return yield* new NotFound({ message: "Robot account not found" });
            }
            yield* auditDroppedMachineKeys({
              projectId: target.projectId,
              reason: `robot-revoke:${params.id}`,
              droppedMachineKeyIds: revoked.droppedMachineKeyIds,
            });
            return { deleted: 1 };
          }),
        ),
      ),
);
