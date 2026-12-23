import type { AuditLogEntry } from "../../src/repositories/audit-logs";

/** The entry a repository stores with a delete, for tests that call it directly. */
export const auditEntryFor = (
  organizationId: string,
  entry: Pick<AuditLogEntry, "action" | "resourceType"> & { readonly resourceId: string },
): AuditLogEntry => ({
  id: crypto.randomUUID(),
  organizationId,
  projectId: null,
  actorId: null,
  actorEmail: "admin@example.com",
  metadata: null,
  source: "session",
  ...entry,
});
