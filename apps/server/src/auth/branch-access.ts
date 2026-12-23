import { Effect } from "effect";

import { Forbidden } from "../errors";
import { ChannelRepo } from "../repositories/channels";
import { ProtectedEnvironmentRepo } from "../repositories/protected-environments";
import { CurrentActor } from "./current-actor";
import { assertAccess } from "./policy";
import { effectiveProjectRole, projectRoleAtLeast } from "./role-matrix";

import type { Action, Resource } from "../models";

/**
 * Gate for a write that changes what a branch serves. The branch name is its
 * environment, as in {@link assertAccess}, but devices receive a branch through
 * channels: a protected channel therefore protects every branch it reaches,
 * whatever the branch is called and whichever channel the caller went through.
 */
export const assertBranchWriteAccess = (
  resource: Resource,
  action: Action,
  branch: {
    readonly projectId: string;
    readonly name: string;
    /** Absent when the write is about to create the branch: no channel serves it yet. */
    readonly id?: string;
  },
) =>
  Effect.gen(function* () {
    yield* assertAccess(resource, action, {
      kind: "environment",
      projectId: branch.projectId,
      environment: branch.name,
    });

    const ctx = yield* CurrentActor;
    if (
      branch.id === undefined ||
      ctx.isSuperadmin ||
      ctx.isOwner ||
      projectRoleAtLeast(effectiveProjectRole(ctx, branch.projectId), "maintainer")
    ) {
      return;
    }

    const protectedEnvironments = yield* ProtectedEnvironmentRepo.use((repo) =>
      repo.listByOrg({ organizationId: ctx.organizationId }),
    );
    if (protectedEnvironments.size === 0) {
      return;
    }
    const branchId = branch.id;
    const channelNames = yield* ChannelRepo.use((repo) =>
      repo.listNamesReachingBranch({ branchId }),
    );
    const protectedChannels = channelNames.filter((name) => protectedEnvironments.has(name));
    if (protectedChannels.length > 0) {
      return yield* new Forbidden({
        message: `Branch "${branch.name}" is served by protected channel${protectedChannels.length === 1 ? "" : "s"} ${protectedChannels.map((name) => `"${name}"`).join(", ")} - this needs the Maintainer role on the project.`,
      });
    }
  });
