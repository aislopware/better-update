import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { auditEntry, logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";
import { assertLiveSession } from "../auth/live-session";
import { assertAccess } from "../auth/policy";
import { effectiveProjectRole, projectRoleAtLeast } from "../auth/role-matrix";
import { Conflict, Forbidden, NotFound } from "../errors";
import { toApiCrudEffect } from "../http/to-api-effect";
import { MemberRepo } from "../repositories/member-repo";
import { OrgVaultRepo } from "../repositories/org-vault";
import { ProjectMemberRepo } from "../repositories/project-members";
import { reconcileVaultAccess } from "./reconcile-vault-access";

// Bind a departure to the vault: drop the member's device wraps in this org and
// flag the vault for rotation. Their cached vault key still matches the live vault
// until an admin rotates, so credential-download paths fail closed until then (see
// vault-lifecycle-revocation §3).
const dropVaultAccess = (userId: string) =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    const vaultRepo = yield* OrgVaultRepo;
    const droppedRecipients = yield* vaultRepo.dropDeviceWrapsForUser({
      organizationId: ctx.organizationId,
      userId,
      reason: `member-removed:${userId}`,
      now: new Date().toISOString(),
    });
    if (droppedRecipients.length > 0) {
      yield* logAudit({
        action: "vault.recipient.dropped",
        resourceType: "vaultAccess",
        resourceId: ctx.organizationId,
        metadata: { reason: "member-removed", userId, droppedRecipients, rotationPending: true },
      });
    }
  });

export const MembersGroupLive = HttpApiBuilder.group(ManagementApi, "members", (handlers) =>
  handlers
    .handle("updateRole", ({ params, payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertAccess("member", "update");
          const ctx = yield* CurrentActor;

          // Granting OR revoking admin changes who administers the org — an
          // owner-only decision (GITLAB-RBAC-SPEC §2, second table). Admins
          // may not mint or depose other admins.
          if (!ctx.isOwner && !ctx.isSuperadmin) {
            return yield* new Forbidden({
              message: "Only an owner can grant or revoke the admin role",
            });
          }
          yield* assertLiveSession;

          const repo = yield* MemberRepo;
          const target = yield* repo.findInOrg({
            id: params.id,
            organizationId: ctx.organizationId,
          });
          if (target === null) {
            return yield* new NotFound({ message: "Member not found" });
          }
          if (target.role === "owner") {
            return yield* new Conflict({
              message: "The owner role cannot be changed (org root, set at creation)",
            });
          }

          yield* repo.updateRole({
            id: params.id,
            organizationId: ctx.organizationId,
            role: payload.role,
          });

          yield* logAudit({
            action: "member.role_update",
            resourceType: "member",
            resourceId: params.id,
            metadata: { from: target.role, to: payload.role },
          });

          // Demoting an admin can strip vault participation (kept only with
          // ≥ developer on some project) — bind the change to the vault
          // recipient set so stripped device wraps drop and the vault flags
          // for rotation (vault-lifecycle-revocation §3.6). The reconcile
          // re-checks participation, so it converges to a no-op otherwise.
          if (payload.role === "member") {
            yield* reconcileVaultAccess({
              organizationId: ctx.organizationId,
              reason: `member-role-change:${params.id}`,
            });
          }

          return { id: params.id, role: payload.role };
        }),
      ),
    )
    .handle("remove", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const ctx = yield* CurrentActor;
          const repo = yield* MemberRepo;

          // Load org-scoped: a member absent in this org is NotFound (never a
          // cross-org delete, mirroring robot-accounts.revoke / invitations.cancel).
          const target = yield* repo.findInOrg({
            id: params.id,
            organizationId: ctx.organizationId,
          });
          if (target === null) {
            return yield* new NotFound({ message: "Member not found" });
          }

          // Anyone may leave: that is the only way out, since Better Auth's own
          // leave route is disabled. Robots have no user id, so never match.
          const isLeaving = target.userId === ctx.userId;
          if (!isLeaving) {
            yield* assertAccess("member", "delete");
            if (target.role === "admin" && !ctx.isOwner && !ctx.isSuperadmin) {
              return yield* new Forbidden({
                message: "Only an owner or a platform superadmin can remove an admin",
              });
            }
          }

          // Removing an owner is an action against the org's root principal, so only
          // an owner (or superadmin) may do it — a non-owner holding `member:delete`
          // must not be able to depose an owner (a de-escalation/sabotage vector).
          // Then the last-owner guard: ownership TRANSFER is out of scope (owner is
          // set once at org creation), but an operator can add a second owner, and a
          // redundant one can be removed while the sole owner never can. Giving up
          // the owner role is what claims the removal, so two owners who remove each
          // other or leave together cannot both go. A removal that fails after it can
          // be sent again: an owner may remove an admin, and anyone may leave.
          if (target.role === "owner") {
            if (!ctx.isOwner && !ctx.isSuperadmin) {
              return yield* new Forbidden({ message: "Only an owner can remove an owner" });
            }
            const released = yield* repo.releaseOwner({
              id: params.id,
              organizationId: ctx.organizationId,
            });
            if (!released) {
              // Not the last owner when the same removal was sent twice: the other
              // request took the role first, and both may finish.
              const current = yield* repo.findInOrg({
                id: params.id,
                organizationId: ctx.organizationId,
              });
              if (current?.role === "owner") {
                return yield* new Conflict({ message: "Cannot remove the last owner" });
              }
            }
          }

          // The member row goes last: a failure before it leaves the person
          // listed, and the removal can be sent again. Every step is idempotent.
          yield* dropVaultAccess(target.userId);
          // Membership rows die with the member (GITLAB-RBAC-SPEC §4a).
          yield* repo.remove({
            id: params.id,
            organizationId: ctx.organizationId,
            audit: yield* auditEntry({
              action: "member.delete",
              resourceType: "member",
              resourceId: params.id,
              metadata: { userId: target.userId, role: target.role, left: isLeaving },
            }),
          });

          // A device the member linked after their wraps were dropped.
          yield* reconcileVaultAccess({
            organizationId: ctx.organizationId,
            reason: `member-removed:${target.userId}`,
          });

          return { deleted: 1 };
        }),
      ),
    )
    .handle("listProjectMemberships", () =>
      toApiCrudEffect(
        Effect.gen(function* () {
          // Same visibility as the member directory itself (member:read =
          // any org member), except that a project is only named to those who
          // can read it, as in the project list.
          yield* assertAccess("member", "read");
          const ctx = yield* CurrentActor;
          const projectMembers = yield* ProjectMemberRepo;
          const summaries = yield* projectMembers.membershipSummariesByOrg({
            organizationId: ctx.organizationId,
          });
          const canRead = (projectId: string) =>
            ctx.isOwner ||
            ctx.isSuperadmin ||
            projectRoleAtLeast(effectiveProjectRole(ctx, projectId), "reporter");
          return {
            items: summaries.map((summary) => ({
              principalId: summary.principalId,
              allProjectsRole: summary.allProjectsRole,
              projects: summary.projects.filter((project) => canRead(project.projectId)),
            })),
          };
        }),
      ),
    )
    .handle("setAllProjects", ({ params, payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          // Org-wide grants are org administration (like org-wide credential
          // bindings), not per-project maintainer work — hence member:update.
          yield* assertAccess("member", "update");
          yield* assertLiveSession;
          const ctx = yield* CurrentActor;
          const repo = yield* MemberRepo;
          const target = yield* repo.findInOrg({
            id: params.id,
            organizationId: ctx.organizationId,
          });
          if (target === null) {
            return yield* new NotFound({ message: "Member not found" });
          }
          // Owners are implicit maintainers on every project already; a row
          // would be dead weight that outlives nothing (owners are permanent).
          if (target.role === "owner") {
            return yield* new Conflict({
              message: "The owner is an implicit maintainer on every project",
            });
          }
          const projectMembers = yield* ProjectMemberRepo;
          const stored = yield* projectMembers.upsertAllProjects({
            id: crypto.randomUUID(),
            organizationId: ctx.organizationId,
            principalType: "member",
            principalId: params.id,
            role: payload.role,
            now: new Date().toISOString(),
          });
          // Removed from the organization since the check above.
          if (!stored) {
            return yield* new NotFound({ message: "Member not found" });
          }
          yield* logAudit({
            action: "projectMember.all_projects_set",
            resourceType: "member",
            resourceId: params.id,
            metadata: { role: payload.role },
          });
          // Lowering the org-wide role to reporter can strip vault
          // participation (≥ developer on SOME project) — reconcile the
          // recipient set (no-op when the member still qualifies elsewhere).
          if (payload.role === "reporter") {
            yield* reconcileVaultAccess({
              organizationId: ctx.organizationId,
              reason: `all-projects-role-change:${params.id}`,
            });
          }
          return { principalId: params.id, role: payload.role };
        }),
      ),
    )
    .handle("removeAllProjects", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertAccess("member", "update");
          const ctx = yield* CurrentActor;
          const projectMembers = yield* ProjectMemberRepo;
          const removed = yield* projectMembers.removeAllProjects({
            organizationId: ctx.organizationId,
            principalType: "member",
            principalId: params.id,
          });
          if (!removed) {
            return yield* new NotFound({
              message: "No org-wide project membership for this member",
            });
          }
          yield* logAudit({
            action: "projectMember.all_projects_remove",
            resourceType: "member",
            resourceId: params.id,
          });
          // Losing the org-wide role can strip vault participation — explicit
          // per-project rows may no longer clear the ≥ developer bar.
          yield* reconcileVaultAccess({
            organizationId: ctx.organizationId,
            reason: `all-projects-remove:${params.id}`,
          });
          return { deleted: 1 };
        }),
      ),
    ),
);
