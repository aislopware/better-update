/** Why nothing can be published above an update that is partway through its rollout. */
export const PUBLISH_DURING_ROLLOUT_MESSAGE =
  "Cannot publish while a per-update rollout is active. Complete or revert the rollout first.";

/**
 * Why the rollout of an update may not become `percentage`, for the person who
 * asked: usually somebody stopping a bad release, so it says how to go on.
 */
export const rolloutRefusal = (params: {
  readonly update: {
    readonly id: string;
    readonly platform: string;
    readonly isEmbedded: boolean;
  };
  /** Newest newer update that some device receives. */
  readonly newerLiveId: string | null;
  /** Newest newer update, whatever its rollout. */
  readonly newerId: string | null;
}): string => {
  const { update, newerLiveId, newerId } = params;
  const subject = `Update ${update.id} (${update.platform})`;
  if (update.isEmbedded) {
    return `${subject} is an embedded baseline, which has no rollout.`;
  }
  if (newerLiveId !== null) {
    return `${subject} is no longer what devices receive, because the newer update ${newerLiveId} is live. Revert ${newerLiveId} first, pause the channel, or publish a rollback with "update rollback".`;
  }
  if (newerId !== null) {
    return `${subject} is not the newest update: ${newerId} is newer and was reverted to 0%. Only 0% or 100% is possible here; percentages from 1 to 99 need the newest update.`;
  }
  return `${subject} changed while its rollout was being edited. Try again.`;
};
