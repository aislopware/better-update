import { Effect } from "effect";

import { Conflict } from "../errors";
import { toDbNull } from "../lib/nullable";
import { BranchRepo, ChannelRepo, ProjectRepo, UpdateRepo } from "../repositories";
import { resolvePublishTime } from "./clock-skew-guard";
import { publishRefusal } from "./publish-refusal";
import { signedIdConflict } from "./signed-id-conflict";

import type {
  CoordinatorResult,
  CreateUpdateRequest,
  EnsureBranchChannelResult,
  RepublishUpdateRequest,
  SerializedAssetRef,
  SerializedUpdate,
} from "../durable-objects/publish-types";
import type { UpdateModel } from "../models";

export type { CoordinatorResult } from "../durable-objects/publish-types";

export interface PublishedUpdateEffectResult {
  readonly update: SerializedUpdate;
  readonly previousLaunchHash: string | null;
  readonly nextLaunchHash: string | null;
}

export interface RepublishedUpdatesEffectResult {
  readonly updates: readonly SerializedUpdate[];
}

interface PublishOperation extends CreateUpdateRequest {
  readonly conflictMessage: string;
}

const channelLinkedElsewhereMessage = (branchName: string) =>
  `Channel "${branchName}" already exists and points to a different branch`;

const channelAlreadyExistsMessage = (branchName: string) =>
  `Channel "${branchName}" already exists in this project`;

const branchDeletedMessage = (branchName: string) =>
  `Branch "${branchName}" was deleted while it was being published to. Publish again.`;

const conflict = <Value>(message: string): CoordinatorResult<Value> => ({ ok: false, message });

const success = <Value>(value: Value): CoordinatorResult<Value> => ({ ok: true, value });

const nowIso = (): string => new Date().toISOString();

const findBranchOptional = (params: { readonly projectId: string; readonly name: string }) =>
  Effect.gen(function* () {
    const repo = yield* BranchRepo;
    return yield* repo
      .findByProjectAndName(params)
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  });

const findChannelOptional = (params: { readonly projectId: string; readonly name: string }) =>
  Effect.gen(function* () {
    const repo = yield* ChannelRepo;
    return yield* repo
      .findByProjectAndName(params)
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  });

const findChannelByIdOptional = (params: { readonly id: string }) =>
  Effect.gen(function* () {
    const repo = yield* ChannelRepo;
    return yield* repo
      .findById(params)
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  });

const resolveBranch = (params: {
  readonly existingBranch: { readonly id: string } | null;
  readonly projectId: string;
  readonly branchName: string;
}) =>
  Effect.gen(function* () {
    if (params.existingBranch !== null) {
      return { id: params.existingBranch.id, created: false } as const;
    }

    const repo = yield* BranchRepo;
    const branchId = crypto.randomUUID();
    return yield* repo
      .insert({
        id: branchId,
        projectId: params.projectId,
        name: params.branchName,
        isBuiltin: false,
        createdAt: nowIso(),
      })
      .pipe(
        Effect.as({ id: branchId, created: true } as const),
        Effect.catch(() =>
          Effect.gen(function* () {
            const branch = yield* findBranchOptional({
              projectId: params.projectId,
              name: params.branchName,
            });
            if (branch === null) {
              return yield* new Conflict({ message: branchDeletedMessage(params.branchName) });
            }
            return { id: branch.id, created: false } as const;
          }),
        ),
      );
  });

const resolveChannel = (params: {
  readonly existingChannel: { readonly id: string } | null;
  readonly projectId: string;
  readonly branchName: string;
  readonly branchId: string;
}) =>
  Effect.gen(function* () {
    if (params.existingChannel !== null) {
      return { id: params.existingChannel.id, created: false } as const;
    }

    const repo = yield* ChannelRepo;
    return yield* repo
      .insert({
        projectId: params.projectId,
        name: params.branchName,
        branchId: params.branchId,
      })
      .pipe(
        Effect.map((inserted) => ({ id: inserted.id, created: true }) as const),
        Effect.catch(() =>
          Effect.gen(function* () {
            const channel = yield* findChannelOptional({
              projectId: params.projectId,
              name: params.branchName,
            });
            if (channel === null) {
              return yield* new Conflict({ message: branchDeletedMessage(params.branchName) });
            }
            return { id: channel.id, created: false } as const;
          }),
        ),
      );
  });

const getExistingMismatch = (
  branch: { readonly id: string } | null,
  channel: { readonly branchId: string } | null,
  branchName: string,
): string | null => {
  if (branch !== null && channel !== null && channel.branchId !== branch.id) {
    return channelLinkedElsewhereMessage(branchName);
  }

  if (branch === null && channel !== null) {
    return channelAlreadyExistsMessage(branchName);
  }

  return null;
};

const toSerializedUpdate = (update: UpdateModel): SerializedUpdate => ({
  id: update.id,
  branchId: update.branchId,
  runtimeVersion: update.runtimeVersion,
  platform: update.platform,
  message: update.message,
  metadataJson: update.metadataJson,
  extraJson: update.extraJson,
  groupId: update.groupId,
  rolloutPercentage: update.rolloutPercentage,
  isRollback: update.isRollback,
  signature: update.signature,
  certificateChain: update.certificateChain,
  manifestBody: update.manifestBody,
  directiveBody: update.directiveBody,
  fingerprintHash: update.fingerprintHash,
  gitCommit: update.gitCommit,
  gitDirty: update.gitDirty,
  isEmbedded: update.isEmbedded,
  totalAssetSize: update.totalAssetSize,
  createdAt: update.createdAt,
});

const getNextLaunchHash = (params: {
  readonly isRollback: boolean;
  readonly assets: readonly SerializedAssetRef[];
}): string | null =>
  params.isRollback ? null : toDbNull(params.assets.find((asset) => asset.isLaunch)?.hash);

export const ensureBranchChannel = (params: {
  readonly projectId: string;
  readonly branchName: string;
}) =>
  Effect.gen(function* () {
    const [existingBranch, existingChannel] = yield* Effect.all(
      [
        findBranchOptional({ projectId: params.projectId, name: params.branchName }),
        findChannelOptional({ projectId: params.projectId, name: params.branchName }),
      ],
      { concurrency: "unbounded" },
    );

    const invalidState = getExistingMismatch(existingBranch, existingChannel, params.branchName);
    if (invalidState !== null) {
      return conflict<EnsureBranchChannelResult>(invalidState);
    }

    const branch = yield* resolveBranch({
      existingBranch,
      projectId: params.projectId,
      branchName: params.branchName,
    });
    const channel = yield* resolveChannel({
      existingChannel,
      projectId: params.projectId,
      branchName: params.branchName,
      branchId: branch.id,
    });
    // Re-read by id as a sanity check for D1's ack-but-not-commit window; this
    // Runs inside a Durable Object so there is no concurrent writer to race.
    const resolvedChannel = yield* findChannelByIdOptional({ id: channel.id });

    if (resolvedChannel === null || resolvedChannel.branchId !== branch.id) {
      return conflict<EnsureBranchChannelResult>(channelLinkedElsewhereMessage(params.branchName));
    }

    return success({
      branchId: branch.id,
      branchCreated: branch.created,
      channelId: channel.id,
      channelCreated: channel.created,
    });
  }).pipe(
    Effect.catchTag("Conflict", ({ message }) =>
      Effect.succeed(conflict<EnsureBranchChannelResult>(message)),
    ),
  );

export const publishUpdate = (params: PublishOperation) =>
  Effect.gen(function* () {
    const updateRepo = yield* UpdateRepo;
    const projectRepo = yield* ProjectRepo;

    const isEmbedded = params.isEmbedded ?? false;
    const refusal = yield* publishRefusal({
      ...params,
      isEmbedded,
      rolloutMessage: params.conflictMessage,
    });
    if (refusal !== null) {
      return conflict<PublishedUpdateEffectResult>(refusal);
    }

    const previousLaunchHash = yield* updateRepo.findLatestLaunchAssetHash({
      branchId: params.branchId,
      platform: params.platform,
      runtimeVersion: params.runtimeVersion,
    });

    const publishTime = yield* resolvePublishTime({
      manifestBody: params.manifestBody,
      directiveBody: params.directiveBody,
      isEmbedded,
      branchId: params.branchId,
      platform: params.platform,
      runtimeVersion: params.runtimeVersion,
    }).pipe(Effect.result);
    if (publishTime._tag === "Failure") {
      return conflict<PublishedUpdateEffectResult>(publishTime.failure.message);
    }

    // A PK collision (a client-chosen id taken since the check above, or on the
    // unsigned path) is a typed Conflict: a clean 409 instead of a crashed DO.
    const insertResult = yield* updateRepo
      .insert({
        ...(params.id === undefined ? {} : { id: params.id }),
        branchId: params.branchId,
        runtimeVersion: params.runtimeVersion,
        platform: params.platform,
        message: params.message,
        metadataJson: params.metadataJson,
        extraJson: params.extraJson,
        groupId: params.groupId,
        rolloutPercentage: params.rolloutPercentage,
        isRollback: params.isRollback,
        signature: params.signature,
        certificateChain: params.certificateChain,
        manifestBody: params.manifestBody,
        directiveBody: params.directiveBody,
        fingerprintHash: params.fingerprintHash,
        gitCommit: params.gitCommit,
        gitDirty: params.gitDirty,
        isEmbedded,
        createdAt: new Date(publishTime.success).toISOString(),
        assets: params.assets,
      })
      .pipe(Effect.result);

    if (insertResult._tag === "Failure") {
      return conflict<PublishedUpdateEffectResult>(insertResult.failure.message);
    }
    const update = insertResult.success;

    // Last activity is WHEN the publish happened (server clock), not the row's
    // created_at — which is now the served commitTime and may be back/forward-
    // dated relative to real time under the publishCreatedAt invariant.
    yield* projectRepo.bumpLastActivityByBranch({
      branchId: params.branchId,
      at: nowIso(),
    });

    return success({
      update: toSerializedUpdate(update),
      previousLaunchHash,
      nextLaunchHash: getNextLaunchHash(params),
    });
  });

export const republishUpdate = (
  params: RepublishUpdateRequest & { readonly conflictMessage: string },
) =>
  Effect.gen(function* () {
    const updateRepo = yield* UpdateRepo;
    const projectRepo = yield* ProjectRepo;

    const idConflicts = yield* Effect.forEach(
      params.updates,
      (update) => signedIdConflict({ id: update.id, branchId: params.branchId }),
      { concurrency: "unbounded" },
    );
    const idConflict = idConflicts.find((message) => message !== null);
    if (idConflict) {
      return conflict<RepublishedUpdatesEffectResult>(idConflict);
    }

    const rolloutStates = yield* Effect.forEach(
      params.updates,
      (update) =>
        updateRepo.hasActiveRollout({
          branchId: params.branchId,
          platform: update.platform,
          runtimeVersion: update.runtimeVersion,
        }),
      { concurrency: "unbounded" },
    );

    if (rolloutStates.some(Boolean)) {
      return conflict<RepublishedUpdatesEffectResult>(params.conflictMessage);
    }

    const publishTimes = yield* Effect.forEach(
      params.updates,
      (update) =>
        Effect.map(
          resolvePublishTime({
            manifestBody: update.manifestBody,
            directiveBody: update.directiveBody,
            isEmbedded: false,
            branchId: params.branchId,
            platform: update.platform,
            runtimeVersion: update.runtimeVersion,
          }),
          (publishMs) => ({ update, publishMs }),
        ),
      { concurrency: "unbounded" },
    ).pipe(Effect.result);
    if (publishTimes._tag === "Failure") {
      return conflict<RepublishedUpdatesEffectResult>(publishTimes.failure.message);
    }

    const insertResult = yield* updateRepo
      .insertBatch({
        branchId: params.branchId,
        groupId: crypto.randomUUID(),
        updates: publishTimes.success.map(({ update, publishMs }, index) => ({
          id: update.id,
          // `+ index`: two copies on one tuple must not tie, or the device would
          // never move from one to the other.
          createdAt: new Date(publishMs + index).toISOString(),
          runtimeVersion: update.runtimeVersion,
          platform: update.platform,
          message: params.message ?? update.message,
          metadataJson: update.metadataJson,
          extraJson: update.extraJson,
          rolloutPercentage: params.rolloutPercentage,
          isRollback: false,
          signature: toDbNull(update.signature),
          certificateChain: toDbNull(update.certificateChain),
          manifestBody: toDbNull(update.manifestBody),
          directiveBody: toDbNull(update.directiveBody),
          fingerprintHash: toDbNull(update.fingerprintHash),
          assets: update.assets,
        })),
      })
      .pipe(Effect.result);
    if (insertResult._tag === "Failure") {
      return conflict<RepublishedUpdatesEffectResult>(insertResult.failure.message);
    }
    const updates = insertResult.success;

    // Last activity is the republish moment (server clock), not a row created_at
    // — those now carry served commitTimes that may be back/forward-dated.
    if (updates.length > 0) {
      yield* projectRepo.bumpLastActivityByBranch({
        branchId: params.branchId,
        at: nowIso(),
      });
    }

    return success({
      updates: updates.map(toSerializedUpdate),
    });
  });
