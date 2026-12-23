import { safeJsonParse } from "@better-update/safe-json";
import { isRecord } from "@better-update/type-guards";
import { Effect } from "effect";
import { countBy, uniqBy } from "es-toolkit";

import type { RepublishBody } from "@better-update/api";

import { assertBranchWriteAccess } from "../auth/branch-access";
import { assertProjectOwnership } from "../auth/ownership";
import { verifySignedUpdate } from "../domain/signed-update-verification";
import { launchUrlError, validateUpdatePublishInput } from "../domain/update-publish-validation";
import { BadRequest, NotFound } from "../errors";
import { requireValue } from "../lib/require-value";
import { BranchRepo, ChannelRepo, UpdateRepo } from "../repositories";
import { assertUpdatesAccess, findUpdateGroup } from "./update-group-access";

type RepublishPayload = typeof RepublishBody.Type;

interface RepublishSourceUpdateWithAssets {
  readonly update: {
    readonly id: string;
    readonly branchId: string;
    readonly runtimeVersion: string;
    readonly platform: "ios" | "android";
    readonly message: string;
    readonly metadataJson: string;
    readonly extraJson: string | null;
    readonly signature: string | null;
    readonly certificateChain: string | null;
    readonly manifestBody: string | null;
    readonly directiveBody: string | null;
    readonly fingerprintHash: string | null;
    readonly isRollback: boolean;
  };
  readonly assets: readonly {
    readonly key: string;
    readonly hash: string;
    readonly isLaunch: boolean;
    readonly contentChecksum?: string | undefined;
  }[];
}

const fail = (message: string) => new BadRequest({ message });

const assertExactlyOneDefined = (params: {
  readonly values: readonly [unknown, unknown];
  readonly message: string;
}) => {
  const definedCount = params.values.filter((value) => value !== undefined).length;
  return definedCount === 1 ? Effect.void : Effect.fail(fail(params.message));
};

const getUpdateAssets = (updateId: string) =>
  Effect.gen(function* () {
    const repo = yield* UpdateRepo;
    return yield* repo.findAssetsByUpdateId({ updateId });
  });

const isSignedOrPrecomputedUpdate = (update: {
  readonly signature: string | null;
  readonly certificateChain: string | null;
  readonly manifestBody: string | null;
  readonly directiveBody: string | null;
}) =>
  update.signature !== null ||
  update.certificateChain !== null ||
  update.manifestBody !== null ||
  update.directiveBody !== null;

const parseExtraJson = (extraJson: string | null): Record<string, unknown> | undefined => {
  if (extraJson === null) {
    return undefined;
  }

  const parsed = safeJsonParse(extraJson);
  return isRecord(parsed) ? parsed : undefined;
};

const resolveSignedRepublishOverrides = (payload: RepublishPayload) =>
  Effect.gen(function* () {
    const overrides = payload.signedUpdates ?? [];
    const duplicateSourceUpdateIds = Object.entries(
      countBy(overrides, (override) => override.sourceUpdateId),
    )
      .filter(([, count]) => count > 1)
      .map(([id]) => id);

    if (duplicateSourceUpdateIds.length > 0) {
      return yield* fail(
        `signedUpdates must contain unique sourceUpdateId values: ${duplicateSourceUpdateIds.join(", ")}`,
      );
    }

    return new Map(overrides.map((override) => [override.sourceUpdateId, override] as const));
  });

export const prepareRepublishUpdates = (params: {
  readonly payload: RepublishPayload;
  readonly projectId: string;
  readonly sourceUpdates: readonly RepublishSourceUpdateWithAssets[];
}) =>
  Effect.gen(function* () {
    const overridesBySourceId = yield* resolveSignedRepublishOverrides(params.payload);
    const sourceIds = new Set(params.sourceUpdates.map(({ update }) => update.id));
    const unknownSourceIds = [...overridesBySourceId.keys()].filter((id) => !sourceIds.has(id));
    if (unknownSourceIds.length > 0) {
      return yield* fail(
        `signedUpdates contain unknown sourceUpdateId values: ${unknownSourceIds.join(", ")}`,
      );
    }

    const missingSignedOverrides = params.sourceUpdates
      .filter(({ update }) => isSignedOrPrecomputedUpdate(update))
      .map(({ update }) => update.id)
      .filter((id) => !overridesBySourceId.has(id));

    if (missingSignedOverrides.length > 0) {
      return yield* fail(
        `Signed or precomputed source updates require replacement signed manifests: ${missingSignedOverrides.join(", ")}`,
      );
    }

    const prepared = yield* Effect.forEach(
      params.sourceUpdates,
      ({ update, assets }) =>
        Effect.gen(function* () {
          const override = overridesBySourceId.get(update.id);
          if (override !== undefined) {
            const id = yield* validateUpdatePublishInput({
              runtimeVersion: update.runtimeVersion,
              assets,
              extra: parseExtraJson(update.extraJson),
              isRollback: false,
              manifestBody: override.manifestBody,
              directiveBody: null,
            });

            // The manifest's own id becomes the row id, as on create.
            const manifestId = yield* requireValue(id, "manifestBody.id");
            const urlError = launchUrlError({
              manifestBody: override.manifestBody,
              projectId: params.projectId,
              updateId: manifestId,
            });
            if (urlError !== undefined) {
              return yield* fail(urlError);
            }

            // SECURITY GATE: validateUpdatePublishInput only checks SHAPE (JSON +
            // asset/runtime/extra match), NOT the signature. Verify the override's
            // signature against its certificate over the EXACT manifest body bytes
            // before persisting — mirroring handlers/updates.ts so a non-verifying
            // or wrong-alg (e.g. ECDSA) republished signed update is rejected with
            // BadRequest and never stored as permanently-unverifiable on-device.
            yield* verifySignedUpdate({
              signature: override.signature,
              certificateChain: override.certificateChain,
              manifestBody: override.manifestBody,
              directiveBody: null,
            });

            return {
              id: manifestId,
              runtimeVersion: update.runtimeVersion,
              platform: update.platform,
              message: update.message,
              metadataJson: update.metadataJson,
              extraJson: update.extraJson,
              signature: override.signature,
              certificateChain: override.certificateChain,
              manifestBody: override.manifestBody,
              directiveBody: null,
              fingerprintHash: update.fingerprintHash,
              assets,
            } as const;
          }

          return {
            runtimeVersion: update.runtimeVersion,
            platform: update.platform,
            message: update.message,
            metadataJson: update.metadataJson,
            extraJson: update.extraJson,
            signature: null,
            certificateChain: null,
            manifestBody: null,
            directiveBody: null,
            fingerprintHash: update.fingerprintHash,
            assets,
          } as const;
        }),
      { concurrency: 1 },
    );

    const reusedIds = Object.entries(
      countBy(
        prepared.flatMap((update) => ("id" in update ? [update.id] : [])),
        (id) => id,
      ),
    )
      .filter(([, count]) => count > 1)
      .map(([id]) => id);
    if (reusedIds.length > 0) {
      return yield* fail(
        `Each signed manifest needs its own id. Used more than once: ${reusedIds.join(", ")}`,
      );
    }
    return prepared;
  });

export const resolveRepublishSource = ({ payload }: { readonly payload: RepublishPayload }) =>
  Effect.gen(function* () {
    yield* assertExactlyOneDefined({
      values: [payload.sourceUpdateId, payload.sourceGroupId],
      message: "Provide exactly one of sourceUpdateId or sourceGroupId",
    });

    const { sourceUpdateId } = payload;
    const sourceUpdates = sourceUpdateId
      ? [yield* UpdateRepo.use((repo) => repo.findById({ id: sourceUpdateId }))]
      : yield* findUpdateGroup(yield* requireValue(payload.sourceGroupId, "sourceGroupId"));

    // Per-source READ gate: republish copies the source's manifest, signature,
    // cert chain and assets into the destination, so the caller must be allowed
    // to READ each source — not merely hold `update:create` on the destination.
    const sourceBranches = yield* assertUpdatesAccess(
      sourceUpdates,
      "read",
      sourceUpdateId ? "Update" : "Update group",
    );

    // What was reviewed on one branch is what gets promoted: a row that reached
    // the group from elsewhere, or a second one for the same devices, would be
    // copied last and win. Publishing refuses such rows; stored ones remain.
    if (sourceBranches.length > 1) {
      return yield* fail(
        "This update group spans several branches, so it cannot be republished as a whole. Republish its updates one at a time.",
      );
    }
    if (
      uniqBy(sourceUpdates, (update) => `${update.platform} ${update.runtimeVersion}`).length !==
      sourceUpdates.length
    ) {
      return yield* fail(
        "This update group has several updates for one platform and runtime version, so it cannot be republished as a whole. Republish its updates one at a time.",
      );
    }
    const { projectId: sourceProjectId } = yield* requireValue(sourceBranches[0], "projectId");

    if (sourceUpdates.some((update) => update.isRollback)) {
      return yield* fail("Cannot republish a rollback directive");
    }
    // A baseline lists only its launch bundle, so a copy would reach devices
    // without the images and fonts that bundle needs.
    if (sourceUpdates.some((update) => update.isEmbedded)) {
      return yield* fail(
        "Cannot republish an embedded baseline. To return devices to the update inside the app, publish a rollback instead.",
      );
    }

    const sourceUpdatesWithAssets = yield* Effect.forEach(
      sourceUpdates,
      (update) =>
        Effect.map(getUpdateAssets(update.id), (assets) => ({
          update,
          assets,
        })),
      { concurrency: "unbounded" },
    );

    // Deleting an update takes its assets in the same batch. One deleted since it
    // was read would be promoted without a bundle, and devices would get nothing.
    const deleted = sourceUpdatesWithAssets.find(
      ({ assets }) => !assets.some((asset) => asset.isLaunch),
    );
    if (deleted !== undefined) {
      return yield* new NotFound({
        message: `Source update ${deleted.update.id} was deleted while it was being republished. Nothing was published.`,
      });
    }

    return {
      projectId: sourceProjectId,
      sourceUpdates: sourceUpdatesWithAssets.toSorted((left, right) =>
        left.update.platform.localeCompare(right.update.platform),
      ),
    };
  });

const findBranch = (id: string) => BranchRepo.use((repo) => repo.findById({ id }));

/** The branch a republish writes to, after its publish gate. */
export const resolveRepublishDestination = (params: {
  readonly payload: RepublishPayload;
  readonly projectId: string;
}) =>
  Effect.gen(function* () {
    yield* assertExactlyOneDefined({
      values: [params.payload.destinationBranchId, params.payload.destinationChannel],
      message: "Provide exactly one of destinationBranchId or destinationChannel",
    });

    if (params.payload.destinationBranchId) {
      const branch = yield* findBranch(params.payload.destinationBranchId);
      if (branch.projectId !== params.projectId) {
        yield* assertProjectOwnership(branch.projectId, "Branch");
        return yield* fail("Source and destination must belong to the same project");
      }
      yield* assertBranchWriteAccess("update", "create", branch);

      return { branchId: branch.id, auditMetadata: { destinationBranchId: branch.id } };
    }

    const name = yield* requireValue(params.payload.destinationChannel, "destinationChannel");
    const channel = yield* ChannelRepo.use((repo) =>
      repo.findByProjectAndName({ projectId: params.projectId, name }),
    );
    // Every channel on the branch receives the copy, not only the named one.
    yield* assertBranchWriteAccess("update", "create", yield* findBranch(channel.branchId));

    return {
      branchId: channel.branchId,
      auditMetadata: { destinationBranchId: channel.branchId, destinationChannel: channel.name },
    };
  });
