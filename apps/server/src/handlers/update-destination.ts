// Where a publish lands, and who may write there.

import { NewChannelName } from "@better-update/api";
import { Effect, Schema } from "effect";

import type { CreateUpdateBody } from "@better-update/api";

import { publishRefusal } from "../application/publish-refusal";
import { logAudit } from "../audit/logger";
import { assertBranchWriteAccess } from "../auth/branch-access";
import { UpdateCoordinator } from "../cloudflare/update-coordinator";
import { PUBLISH_DURING_ROLLOUT_MESSAGE } from "../domain/rollout-refusal";
import { BadRequest, Conflict, NotFound } from "../errors";
import { toDbNull } from "../lib/nullable";
import { BranchRepo, ChannelRepo } from "../repositories";

const publishBranchById = (params: { readonly projectId: string; readonly branchId: string }) =>
  Effect.gen(function* () {
    const branch = yield* BranchRepo.use((repo) => repo.findById({ id: params.branchId }));
    if (branch.projectId !== params.projectId) {
      return yield* new NotFound({ message: "Branch not found" });
    }
    yield* assertBranchWriteAccess("update", "create", branch);
    return branch.id;
  });

/** A publish by name creates the channel when it is missing, under the same rule as `channels create`. */
const assertChannelNameUsable = (params: { readonly projectId: string; readonly name: string }) =>
  Schema.is(NewChannelName)(params.name)
    ? Effect.void
    : ChannelRepo.use((repo) => repo.findByProjectAndName(params)).pipe(
        Effect.asVoid,
        Effect.catchTag(
          "NotFound",
          () =>
            new BadRequest({
              message: `This publish would create the channel ${JSON.stringify(params.name)}, which no device can ask for: a channel name must not start or end with whitespace or contain control characters.`,
            }),
        ),
      );

const publishBranchByName = (params: {
  readonly projectId: string;
  readonly updateId: string | undefined;
  readonly payload: typeof CreateUpdateBody.Type;
}) =>
  Effect.gen(function* () {
    const { projectId, payload } = params;
    const branchName = payload.branch;
    // Publish gate BEFORE ensureBranchChannel — otherwise an actor with project
    // ownership but no `update:create` on this environment would create branch +
    // channel rows (and bypass the archived guard) before being rejected.
    const existing = yield* BranchRepo.use((repo) =>
      repo.findByProjectAndName({ projectId, name: branchName }),
    ).pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
    yield* assertBranchWriteAccess("update", "create", existing ?? { projectId, name: branchName });

    yield* assertChannelNameUsable({ projectId, name: branchName });
    // The coordinator refuses these too, but by then the channel would exist.
    const refusal = yield* publishRefusal({
      id: params.updateId,
      branchId: existing === null ? null : existing.id,
      projectId,
      groupId: payload.groupId,
      platform: payload.platform,
      runtimeVersion: payload.runtimeVersion,
      isEmbedded: payload.isEmbedded ?? false,
      manifestBody: toDbNull(payload.manifestBody),
      rolloutMessage: PUBLISH_DURING_ROLLOUT_MESSAGE,
    });
    if (refusal !== null) {
      return yield* new Conflict({ message: refusal });
    }

    const coordinator = yield* UpdateCoordinator;
    const ensured = yield* coordinator.ensureBranchChannel({ projectId, branchName });
    if (!ensured.ok) {
      return yield* new Conflict({ message: ensured.message });
    }
    const { branchId, branchCreated, channelId, channelCreated } = ensured.value;
    const metadata = { name: branchName, projectId, source: "update.create" };

    if (branchCreated) {
      yield* logAudit({
        action: "branch.create",
        resourceType: "branch",
        resourceId: branchId,
        projectId,
        metadata,
      });
    }
    if (channelCreated) {
      yield* logAudit({
        action: "channel.create",
        resourceType: "channel",
        resourceId: channelId,
        projectId,
        metadata,
      });
    }
    return branchId;
  });

/**
 * The branch a create publishes to, after its access gate. `branchId` wins and
 * never creates anything; a name creates the missing branch and channel, unless
 * the update would be refused anyway.
 */
export const resolvePublishBranch = (params: {
  readonly projectId: string;
  /** The id the update will get, when it does not come from the server. */
  readonly updateId: string | undefined;
  readonly payload: typeof CreateUpdateBody.Type;
}) =>
  params.payload.branchId === undefined
    ? publishBranchByName(params)
    : publishBranchById({ projectId: params.projectId, branchId: params.payload.branchId });
