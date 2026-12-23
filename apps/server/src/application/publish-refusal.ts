import { Effect } from "effect";

import { UpdateRepo } from "../repositories";
import { groupConflict } from "./group-conflict";
import { signedIdConflict } from "./signed-id-conflict";

import type { Platform } from "../models";

const embeddedIdInUseMessage = (id: string) =>
  `Update id "${id}" is already in use by another update; the embedded baseline id (the binary's app.manifest UUID) must be unique`;

/**
 * Why a pinned embedded-baseline id cannot be registered, or null. Read only:
 * the insert itself replaces an earlier registration of the same baseline, in
 * the same batch (re-uploading the same --embedded-id after a reset, retry or CI
 * step is a normal operator workflow).
 *
 * Anything else holding the id is refused: another tuple or project, and an OTA
 * update of the same tuple, which devices may be running.
 */
const embeddedIdConflict = (params: {
  readonly id?: string | undefined;
  readonly branchId: string | null;
  readonly runtimeVersion: string;
  readonly platform: Platform;
}) =>
  Effect.gen(function* () {
    if (params.id === undefined) {
      return null;
    }

    const updateRepo = yield* UpdateRepo;
    const existing = yield* updateRepo
      .findById({ id: params.id })
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));

    if (existing === null) {
      return null;
    }

    const isSameBaseline =
      existing.isEmbedded &&
      existing.branchId === params.branchId &&
      existing.runtimeVersion === params.runtimeVersion &&
      existing.platform === params.platform;

    return isSameBaseline ? null : embeddedIdInUseMessage(params.id);
  });

/**
 * Why the stored updates do not let this one be published, or null. Read only,
 * so it can also run before the branch and channel of a publish are created:
 * the coordinator, which publishes one at a time, has the last word.
 */
export const publishRefusal = (params: {
  readonly id?: string | undefined;
  /** Null when the branch does not exist yet. */
  readonly branchId: string | null;
  /** Needed without a branch, to tell which other updates may be named. */
  readonly projectId?: string;
  readonly groupId: string;
  readonly platform: Platform;
  readonly runtimeVersion: string;
  readonly isEmbedded: boolean;
  readonly manifestBody: string | null;
  readonly rolloutMessage: string;
}) =>
  Effect.gen(function* () {
    const { branchId, platform, runtimeVersion } = params;
    const signedId = params.manifestBody === null ? undefined : params.id;
    const idConflict = yield* params.isEmbedded
      ? embeddedIdConflict(params)
      : signedIdConflict({ ...params, id: signedId });
    const identityConflict = idConflict ?? (yield* groupConflict(params));
    if (identityConflict !== null || branchId === null) {
      return identityConflict;
    }

    const updateRepo = yield* UpdateRepo;
    const activeRollout = yield* updateRepo.hasActiveRollout({
      branchId,
      platform,
      runtimeVersion,
    });
    return activeRollout ? params.rolloutMessage : null;
  });
