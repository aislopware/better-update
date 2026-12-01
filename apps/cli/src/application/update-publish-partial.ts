import { Effect } from "effect";

import { UpdatePublishError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";

import type { Platform } from "../lib/build-profile";

interface PublishedPlatform {
  readonly platform: Platform;
  readonly updateId: string;
}

/**
 * The failure of a publish in which earlier platforms already went live. Each
 * platform's update is created (and served) as soon as it is published, so a
 * later failure leaves those updates live: the message lists them for humans,
 * and `data.published` carries them into the `--json` error envelope.
 */
export const partialPublishError = (params: {
  readonly groupId: string;
  readonly published: readonly PublishedPlatform[];
  readonly failedPlatform: Platform;
  readonly error: unknown;
}): UpdatePublishError =>
  new UpdatePublishError({
    message: [
      `Publishing ${params.failedPlatform} failed: ${formatCause(params.error)}`,
      `These updates of group ${params.groupId} were already published and are live:`,
      ...params.published.map((entry) => `  ${entry.platform}: ${entry.updateId}`),
      `Re-run with --platform ${params.failedPlatform} to publish the rest (as a new group), or revert the live update(s).`,
    ].join("\n"),
    data: {
      published: params.published.map((entry) => ({
        platform: entry.platform,
        updateId: entry.updateId,
        groupId: params.groupId,
      })),
      failedPlatform: params.failedPlatform,
    },
  });

/**
 * Publish each platform in order, stopping at the first failure. A failure on
 * the first platform passes through untouched (nothing is live); a failure
 * after one or more platforms succeeded becomes {@link partialPublishError}.
 */
export const publishPlatformsInOrder = <Result extends PublishedPlatform, Err, Req>(params: {
  readonly platforms: readonly Platform[];
  readonly groupId: string;
  readonly publishOne: (platform: Platform) => Effect.Effect<Result, Err, Req>;
}): Effect.Effect<readonly Result[], Err | UpdatePublishError, Req> =>
  Effect.reduce(
    params.platforms,
    (): readonly Result[] => [],
    (published, platform) =>
      params.publishOne(platform).pipe(
        Effect.map((result): readonly Result[] => [...published, result]),
        Effect.catch((error) =>
          Effect.fail(
            published.length === 0
              ? error
              : partialPublishError({
                  groupId: params.groupId,
                  published,
                  failedPlatform: platform,
                  error,
                }),
          ),
        ),
      ),
  );
