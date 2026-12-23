import { Effect } from "effect";

import { CurrentActor } from "../auth/current-actor";
import { toDbNull } from "../lib/nullable";
import { orLogFailure } from "../middleware/logging";
import { AuditLogRepo } from "../repositories/audit-logs";

import type { AuditLogResourceType } from "../models";

interface AuditParams {
  action: string;
  resourceType: AuditLogResourceType;
  resourceId?: string | undefined;
  projectId?: string | undefined;
  metadata?: Record<string, unknown>;
}

/** For a repository that stores the entry in the batch of the change itself. */
export const auditEntry = (params: AuditParams) =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    return {
      id: crypto.randomUUID(),
      organizationId: ctx.organizationId,
      projectId: toDbNull(params.projectId),
      // Robot principals carry no user id — attribute them by robot_account.id
      // so two robots in one org never collapse into an indistinct "robot" actor.
      actorId: ctx.userId ?? ctx.robotId,
      actorEmail: ctx.actorEmail,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: toDbNull(params.resourceId),
      metadata: params.metadata ? JSON.stringify(params.metadata) : null,
      source: ctx.source,
    };
  });

/**
 * Record a change that has been made. The change stands whatever happens here, so
 * a failure does not fail the request: the caller would send it again and be told
 * that its target is gone. The insert is tried twice, then the whole entry goes to
 * the logs.
 */
export const logAudit = (params: AuditParams) =>
  Effect.gen(function* () {
    const repo = yield* AuditLogRepo;
    const entry = yield* auditEntry(params);
    yield* repo.insert(entry).pipe(
      // A D1 error is a defect, and `retry` only sees failures.
      Effect.sandbox,
      Effect.retry({ times: 1 }),
      orLogFailure("Audit entry not stored", { entry }),
    );
  });

/**
 * Record that a secret is handed out. Call it before the answer: without a record
 * the request fails, and nothing leaves the server.
 */
export const logSecretAccess = (params: AuditParams) =>
  Effect.gen(function* () {
    const repo = yield* AuditLogRepo;
    yield* repo.insert(yield* auditEntry(params));
  });
