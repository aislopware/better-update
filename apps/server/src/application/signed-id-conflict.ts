import { Effect } from "effect";

import { BranchRepo, UpdateRepo } from "../repositories";

const SIGN_AGAIN =
  "sign a manifest with a new id, a new createdAt and the new id in launchAsset.url (`better-update update promote <id> --channel <name> --private-key-path <pem>`)";

const branchById = (id: string) =>
  Effect.gen(function* () {
    const repo = yield* BranchRepo;
    return yield* repo.findById({ id }).pipe(Effect.orElseSucceed(() => null));
  });

/**
 * Why a signed manifest cannot be stored because its id is taken, or null.
 *
 * The id inside a signed manifest is the update's id, so one manifest is one
 * update: the message has to say how to go on. Run it before the other publish
 * checks: a manifest published twice also fails the clock-skew one, whose advice
 * would mislead. The primary key stays the backstop for a race between branches.
 */
export const signedIdConflict = (params: {
  /** Absent on an update that is not signed. */
  readonly id: string | undefined;
  /** Null when the branch does not exist yet; its project is then `projectId`. */
  readonly branchId: string | null;
  readonly projectId?: string;
}) =>
  Effect.gen(function* () {
    const { id, branchId } = params;
    if (id === undefined) {
      return null;
    }
    const updateRepo = yield* UpdateRepo;
    const existing = yield* updateRepo.findById({ id }).pipe(Effect.orElseSucceed(() => null));
    if (existing === null) {
      return null;
    }
    const [target, holder] = yield* Effect.all(
      [
        branchId === null ? Effect.succeed(null) : branchById(branchId),
        branchById(existing.branchId),
      ],
      { concurrency: "unbounded" },
    );
    const projectId = target === null ? params.projectId : target.projectId;
    if (holder === null || holder.projectId !== projectId) {
      return `Update id ${id} is already in use. Sign a manifest with a new id.`;
    }
    if (holder.id === branchId) {
      return `Update ${id} is already live on branch ${holder.name}: an earlier attempt published this manifest, so there is nothing left to do. To publish it again as a new update, ${SIGN_AGAIN}.`;
    }
    return `Update ${id} already exists on branch ${holder.name}, so this manifest was already published. To publish it elsewhere, ${SIGN_AGAIN}, or point the channel at that branch.`;
  });
