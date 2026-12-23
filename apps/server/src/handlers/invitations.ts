import { compact, toDbNull, toOptional } from "@better-update/type-guards";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import type { Invitation } from "@better-update/api";

import { ManagementApi } from "../api";
import { logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";
import { assertLiveSession } from "../auth/live-session";
import { assertAccess } from "../auth/policy";
import { effectiveProjectRole, projectRoleAtLeast } from "../auth/role-matrix";
import { cloudflareEnv } from "../cloudflare/context";
import { EmailService } from "../domain/email-service";
import { Forbidden, NotFound } from "../errors";
import { toApiCrudEffect, toApiForbiddenEffect, toApiReadEffect } from "../http/to-api-effect";
import { renderInviteEmail } from "../lib/email-templates";
import { structuredLog } from "../middleware/logging";
import { AuthMetaRepo } from "../repositories/auth-meta";
import { InvitationRepo } from "../repositories/invitations";
import { ProjectRepo } from "../repositories/projects";

import type { ProjectRole } from "../models";
import type {
  InvitationModel,
  InvitationProjectGrantModel,
  ReplacedInvitation,
} from "../repositories/invitations";

const DEFAULT_ROLE = "member";

const toApiInvitation = (model: InvitationModel): Invitation => ({
  id: model.id,
  email: model.email,
  role: model.role,
  status: model.status,
  expiresAt: model.expiresAt,
  createdAt: model.createdAt,
});

// Validate the project grants an invitation carries (GITLAB-RBAC-SPEC §4c)
// BEFORE writing anything: every project must belong to the acting org
// (cross-org grants are NotFound), and the inviter must hold Maintainer on
// each granted project (org admin/owner hold it implicitly) — an inviter
// cannot hand out access they do not administer.
const validateProjectGrants = (grants: readonly InvitationProjectGrantModel[]) =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    const projectRepo = yield* ProjectRepo;
    const projectById = yield* projectRepo.findByIds({
      ids: grants.map((grant) => grant.projectId),
    });
    yield* Effect.forEach(
      grants,
      (grant) =>
        Effect.gen(function* () {
          const project = projectById.get(grant.projectId);
          if (project === undefined || project.organizationId !== ctx.organizationId) {
            return yield* new NotFound({ message: `Project not found: ${grant.projectId}` });
          }
          if (
            !ctx.isOwner &&
            !ctx.isSuperadmin &&
            !projectRoleAtLeast(effectiveProjectRole(ctx, project.id), "maintainer")
          ) {
            return yield* new Forbidden({
              message: `Cannot grant access to a project you do not maintain: ${project.name}`,
            });
          }
          return undefined;
        }),
      { discard: true },
    );
  });

// One row for the invitation, one for the grants it carries, and one for each
// pending invitation it cancelled: with both roles, so that nobody can quietly
// turn an admin invitation into a member one.
const auditCreatedInvitation = (params: {
  readonly invitation: InvitationModel;
  readonly replaced: readonly ReplacedInvitation[];
  readonly grants: readonly InvitationProjectGrantModel[];
  readonly allProjectsRole: ProjectRole | null;
}) =>
  Effect.gen(function* () {
    const { invitation, replaced, grants, allProjectsRole } = params;
    yield* logAudit({
      action: "invitation.create",
      resourceType: "invitation",
      resourceId: invitation.id,
      metadata: { email: invitation.email, role: invitation.role },
    });
    if (grants.length > 0 || allProjectsRole !== null) {
      yield* logAudit({
        action: "invitation.grants_set",
        resourceType: "invitation",
        resourceId: invitation.id,
        metadata: compact({
          email: invitation.email,
          projects: grants.length > 0 ? grants : undefined,
          allProjectsRole: toOptional(allProjectsRole),
        }),
      });
    }
    yield* Effect.forEach(
      replaced,
      (old) =>
        logAudit({
          action: "invitation.replace",
          resourceType: "invitation",
          resourceId: old.id,
          metadata: {
            email: invitation.email,
            from: old.role,
            to: invitation.role,
            newInvitationId: invitation.id,
          },
        }),
      { discard: true },
    );
  });

// Build + send the invite email. A delivery failure is logged and swallowed
// (never fails the request): the pending invitation row is already written, so
// an admin can invite the address again, which replaces it.
const sendInviteEmail = (params: {
  readonly invitationId: string;
  readonly recipientEmail: string;
  readonly role: string;
  readonly inviterName: string;
  readonly organizationName: string;
}) =>
  Effect.gen(function* () {
    const env = yield* cloudflareEnv;
    const emailService = yield* EmailService;
    const acceptUrl = `${env.BETTER_AUTH_URL}/accept-invitation?id=${params.invitationId}`;
    const rendered = renderInviteEmail({
      inviterName: params.inviterName,
      organizationName: params.organizationName,
      recipientEmail: params.recipientEmail,
      role: params.role,
      acceptUrl,
    });
    yield* emailService.send({
      // The deployment's verified sender (a config `vars` entry).
      from: env.EMAIL_SENDER_ADDRESS,
      to: params.recipientEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        structuredLog("error", "sendInvitationEmail failed", {
          invitationId: params.invitationId,
          recipient: params.recipientEmail,
          cause: error instanceof Error ? error.message : String(error),
        });
      }),
    ),
  );

const inviterDisplayName = (name: string, email: string): string => {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : email;
};

export const InvitationsGroupLive = HttpApiBuilder.group(ManagementApi, "invitations", (handlers) =>
  handlers
    .handle("list", () =>
      toApiForbiddenEffect(
        Effect.gen(function* () {
          yield* assertAccess("invitation", "read");
          const ctx = yield* CurrentActor;
          const repo = yield* InvitationRepo;
          const invitations = yield* repo.list({ organizationId: ctx.organizationId });
          return { items: invitations.map(toApiInvitation) };
        }),
      ),
    )
    .handle("create", ({ payload }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertAccess("invitation", "create");
          yield* assertLiveSession;
          const ctx = yield* CurrentActor;
          // The `invitation.inviter_id` column FK-references `user(id)` and
          // better-auth's accept flow creates the member from this row, so the
          // inviter must be a real user. Robot principals have no `userId`.
          if (ctx.userId === null) {
            return yield* new Forbidden({
              message: "A robot account cannot create invitations; sign in as a member",
            });
          }
          const role = payload.role ?? DEFAULT_ROLE;

          // Inviting an ADMIN mints an org administrator on accept — an
          // owner-only decision, same guard as the member role change.
          if (role === "admin" && !ctx.isOwner && !ctx.isSuperadmin) {
            return yield* new Forbidden({
              message: "Only an owner can invite an admin",
            });
          }

          // De-dup by project id (last spelling wins), then validate against
          // the inviter BEFORE writing anything.
          const grants = [
            ...new Map(
              (payload.projects ?? []).map((grant) => [
                grant.projectId,
                { projectId: grant.projectId, role: grant.role },
              ]),
            ).values(),
          ];
          yield* validateProjectGrants(grants);

          // An org-wide ("all projects") grant spans projects the inviter may
          // not maintain — including future ones — so it is org administration:
          // same member:update gate as the members set-all-projects endpoint.
          const allProjectsRole = toDbNull(payload.allProjectsRole);
          if (allProjectsRole !== null) {
            yield* assertAccess("member", "update");
          }

          const metaRepo = yield* AuthMetaRepo;
          const repo = yield* InvitationRepo;

          const { invitation: created, replaced } = yield* repo.create({
            organizationId: ctx.organizationId,
            email: payload.email,
            role,
            inviterUserId: ctx.userId,
            grants,
            allProjectsRole,
          });
          yield* auditCreatedInvitation({ invitation: created, replaced, grants, allProjectsRole });

          const inviter = yield* metaRepo.findUserById(ctx.userId);
          const organization = yield* metaRepo.findOrganizationById(ctx.organizationId);
          yield* sendInviteEmail({
            invitationId: created.id,
            recipientEmail: created.email,
            role,
            inviterName: inviter ? inviterDisplayName(inviter.name, inviter.email) : ctx.actorEmail,
            organizationName: organization ? organization.name : ctx.organizationId,
          });

          return toApiInvitation(created);
        }),
      ),
    )
    .handle("cancel", ({ params }) =>
      toApiReadEffect(
        Effect.gen(function* () {
          yield* assertAccess("invitation", "cancel");
          const ctx = yield* CurrentActor;
          const repo = yield* InvitationRepo;
          const canceled = yield* repo.cancel({
            id: params.id,
            organizationId: ctx.organizationId,
          });
          if (!canceled) {
            return yield* new NotFound({ message: "Invitation not found" });
          }
          yield* logAudit({
            action: "invitation.cancel",
            resourceType: "invitation",
            resourceId: params.id,
          });
          return { deleted: 1 };
        }),
      ),
    ),
);
