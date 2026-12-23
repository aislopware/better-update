import { Effect } from "effect";

import { NotFound } from "../errors";
import { ProjectRepo } from "../repositories/projects";
import { CurrentActor } from "./current-actor";

/**
 * Returns 404 (not 403) for cross-org access, so an id says nothing about other
 * organizations. `label` is what the repository's own NotFound calls the
 * resource ("<label> not found"): with it, an id of another organization is
 * answered like one that does not exist.
 */
export const assertOrgOwnership = (resourceOrgId: string, label = "Resource") =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    if (resourceOrgId !== ctx.organizationId) {
      return yield* new NotFound({ message: `${label} not found` });
    }
  });

/** `label` names the resource the project was found through, if it is not the project itself. */
export const assertProjectOwnership = (projectId: string, label = "Project") =>
  Effect.gen(function* () {
    const repo = yield* ProjectRepo;
    const orgId = yield* repo.findOrgIdById({ id: projectId });
    yield* assertOrgOwnership(orgId, label);
  });
