import { Schema } from "effect";

import { DateTimeString, Id } from "./common";

export const AuditLogResourceType = Schema.Literals([
  "project",
  "branch",
  "channel",
  "update",
  "environment",
  "build",
  "appleCredential",
  "androidCredential",
  "iosBundleConfiguration",
  "envVar",
  "device",
  "webhook",
  "iosAppMetadata",
  "submission",
  "vaultAccess",
  "policy",
  "group",
  "policyAttachment",
  "robotAccount",
  "credentialBinding",
  "invitation",
  "member",
  "organization",
  // Only on old rows: replaced by `robotAccount` and the per-platform credential types.
  "apiKey",
  "credential",
]);

export type AuditLogResourceType = typeof AuditLogResourceType.Type;

// `api-key` is only on old rows, written before robot accounts replaced API keys.
export const AuditLogSource = Schema.Literals(["session", "robot", "api-key"]);

export const AuditLog = Schema.Struct({
  id: Id,
  organizationId: Id,
  actorId: Schema.NullOr(Schema.String),
  actorEmail: Schema.String,
  action: Schema.String,
  resourceType: AuditLogResourceType,
  resourceId: Schema.NullOr(Schema.String),
  metadata: Schema.NullOr(Schema.String),
  source: AuditLogSource,
  createdAt: DateTimeString,
}).annotate({ identifier: "AuditLog" });
export type AuditLog = typeof AuditLog.Type;
