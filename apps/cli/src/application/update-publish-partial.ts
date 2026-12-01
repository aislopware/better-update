import { Cause, Effect } from "effect";

import { PartialCompletionError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";

import type { Platform } from "../lib/build-profile";

interface PublishedPlatform {
  readonly platform: Platform;
  readonly updateId: string;
}

/** An update that went live before a later platform of the same publish failed. */
export interface PublishedUpdateRef {
  readonly platform: Platform;
  readonly updateId: string;
  readonly groupId: string;
}

/** The `--json` error envelope `data` of a partial publish. */
export interface PartialPublishData {
  readonly published: readonly PublishedUpdateRef[];
  readonly failedPlatform: Platform;
}

/**
 * Wrap the failure (a tagged error or a defect) of a publish in which earlier
 * platforms already went live. Each platform's update is served as soon as it
 * is created, so those updates stay live: the boundary reports the original
 * tag and exit code, lists them after the human message, and carries them in
 * the envelope's `data.published`.
 */
export const partialPublishError = (params: {
  readonly groupId: string;
  readonly published: readonly PublishedPlatform[];
  readonly failedPlatform: Platform;
  readonly failure: unknown;
}): PartialCompletionError => {
  const detail = [
    `Publishing ${params.failedPlatform} failed after these updates of group ${params.groupId} were already published (they are live):`,
    ...params.published.map((entry) => `  ${entry.platform}: ${entry.updateId}`),
    `Re-run with --platform ${params.failedPlatform} to publish the rest (as a new group), or revert the live update(s).`,
  ].join("\n");
  return new PartialCompletionError({
    message: `${formatCause(params.failure)}\n${detail}`,
    failure: params.failure,
    data: {
      published: params.published.map((entry) => ({
        platform: entry.platform,
        updateId: entry.updateId,
        groupId: params.groupId,
      })),
      failedPlatform: params.failedPlatform,
    } satisfies PartialPublishData,
    detail,
  });
};

/**
 * Publish each platform in order, stopping at the first failure. A failure (or
 * defect) on the first platform passes through untouched: nothing is live. One
 * after a platform succeeded becomes {@link partialPublishError} around the
 * original failure. Interruption always passes through.
 */
export const publishPlatformsInOrder = <Result extends PublishedPlatform, Err, Req>(params: {
  readonly platforms: readonly Platform[];
  readonly groupId: string;
  readonly publishOne: (platform: Platform) => Effect.Effect<Result, Err, Req>;
}): Effect.Effect<readonly Result[], Err | PartialCompletionError, Req> =>
  Effect.reduce(
    params.platforms,
    (): readonly Result[] => [],
    (published, platform) =>
      params.publishOne(platform).pipe(
        Effect.map((result): readonly Result[] => [...published, result]),
        Effect.catchCause((cause): Effect.Effect<never, Err | PartialCompletionError> =>
          published.length === 0 || Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.fail(
                partialPublishError({
                  groupId: params.groupId,
                  published,
                  failedPlatform: platform,
                  failure: Cause.squash(cause),
                }),
              ),
        ),
      ),
  );
