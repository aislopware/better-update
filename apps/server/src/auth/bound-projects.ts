import { Effect } from "effect";

import { ProjectCredentialBindingRepo } from "../repositories/project-credential-bindings";
import { CurrentActor } from "./current-actor";
import { effectiveProjectRole } from "./role-matrix";

import type { CredentialBindingType, CurrentActor as CurrentActorModel } from "../models";
import type { CredentialBindingSummary } from "../repositories/project-credential-bindings";

/**
 * The binding fields of a credential response. Names are given only for the
 * projects the actor may read: a member who sees a credential through one
 * project must not learn the names of the others.
 */
export const boundProjectFields = (
  ctx: CurrentActorModel,
  binding: CredentialBindingSummary | undefined,
) => ({
  boundProjectIds: binding?.projectIds ?? [],
  boundProjects: (binding?.projects ?? []).filter(
    (project) => ctx.isSuperadmin || effectiveProjectRole(ctx, project.id) !== null,
  ),
  boundToAllProjects: binding?.allProjects ?? false,
});

export type BoundProjectFields = ReturnType<typeof boundProjectFields>;

/** {@link boundProjectFields} of one resource, for responses that carry a single credential. */
export const loadBoundProjectFields = (resource: {
  readonly resourceType: CredentialBindingType;
  readonly resourceId: string;
}) =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    const bindings = yield* (yield* ProjectCredentialBindingRepo).bindingsByResource({
      organizationId: ctx.organizationId,
      resourceType: resource.resourceType,
    });
    return boundProjectFields(ctx, bindings.get(resource.resourceId));
  });
