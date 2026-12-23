import { Forbidden } from "../errors";

import type { CredentialBindingType } from "../models";

/**
 * One-line remediation appended to binding-gate 403s: names the exact
 * resource and the CLI command an org admin runs to fix it. Without a known
 * target project the placeholder keeps the command copy-pasteable.
 */
export const bindingHint = (
  resourceType: CredentialBindingType,
  resourceId: string,
  projectId?: string,
): string =>
  `an org admin can bind it: \`better-update credentials bindings add ${resourceType} ${resourceId} --project ${projectId ?? "<project-id>"}\``;

/**
 * Anyone may create a project and becomes its maintainer, and an all-projects
 * binding covers that project too. So no project role is enough to take the
 * credential from everybody else (spec §1a). Binding it would not help either,
 * hence no hint.
 */
export const sharedCredentialDeleteDenied = (resource: "androidCredential" | "appleCredential") =>
  new Forbidden({
    message: `Insufficient permission: ${resource}:delete — this credential is shared with all projects, so only an org admin can delete it`,
  });
