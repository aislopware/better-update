import type { Effect } from "effect";

import { PartialCompletionError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { runInOrder } from "../lib/run-in-order";

import type { Platform } from "../lib/build-profile";

/** An update that went live before the publish stopped. */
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

const liveLines = (groupId: string, published: readonly PublishedUpdateRef[]) => [
  `These updates of group ${groupId} were already published (they are live):`,
  ...published.map((entry) => `  ${entry.platform}: ${entry.updateId}`),
];

/**
 * Wrap the failure (a tagged error or a defect) of a publish after one or more
 * updates were created. Each update is served as soon as it is created, so
 * those stay live: the boundary reports the original tag and exit code, lists
 * them after the human message, and carries them in `data.published`.
 */
export const partialPublishError = (params: {
  readonly groupId: string;
  readonly published: readonly PublishedUpdateRef[];
  readonly failedPlatform: Platform;
  readonly failure: unknown;
}): PartialCompletionError => {
  const detail = [
    `Publishing ${params.failedPlatform} failed.`,
    ...liveLines(params.groupId, params.published),
    `Re-run with --platform for the platforms not listed to publish the rest (as a new group), or revert the live update(s).`,
  ].join("\n");
  return new PartialCompletionError({
    message: `${formatCause(params.failure)}\n${detail}`,
    failure: params.failure,
    data: {
      published: params.published,
      failedPlatform: params.failedPlatform,
    } satisfies PartialPublishData,
    detail,
  });
};

/**
 * Publish each platform in order. `publishOne` calls `markLive(updateId)` as
 * soon as the platform's update row exists, so a failure in a later phase of
 * the same platform (sourcemap, patches) or of a later platform reports it
 * (see `runInOrder`).
 */
export const publishPlatformsInOrder = <Result, Err, Req>(params: {
  readonly platforms: readonly Platform[];
  readonly groupId: string;
  readonly publishOne: (
    platform: Platform,
    markLive: (updateId: string) => Effect.Effect<void>,
  ) => Effect.Effect<Result, Err, Req>;
}): Effect.Effect<readonly Result[], Err | PartialCompletionError, Req> =>
  runInOrder({
    items: params.platforms,
    runOne: (platform, markLive: (live: PublishedUpdateRef) => Effect.Effect<void>) =>
      params.publishOne(platform, (updateId) =>
        markLive({ platform, updateId, groupId: params.groupId }),
      ),
    onPartial: ({ live, failedItem, error }) =>
      partialPublishError({
        groupId: params.groupId,
        published: live,
        failedPlatform: failedItem,
        failure: error,
      }),
    describeLive: (live) => ["Publish interrupted.", ...liveLines(params.groupId, live)].join("\n"),
  });
