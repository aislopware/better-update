/**
 * App Store **phased release** ("staged rollout") operations on the headless ASC
 * (`@expo/apple-utils`) entity layer. Backs `app-store rollout`: start a phased
 * release, report its progress, and pause / resume / complete it. A phased
 * release ramps an automatically-released update to 1%→2%→…→100% of users over
 * seven days.
 */
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import { wrapConnect } from "../lib/apple-asc-connect";
import { AppStoreError } from "../lib/exit-codes";
import { getApp } from "./app-store-versions";

/** A phased release projected to the fields the CLI surfaces. */
export interface RolloutView {
  readonly versionString: string;
  readonly state: string;
  readonly currentDayNumber: number | null;
  readonly startDate: string | null;
}

const toView = (
  versionString: string,
  phased: AppleUtils.AppStoreVersionPhasedRelease,
): RolloutView => ({
  versionString,
  state: phased.attributes.phasedReleaseState ?? "UNKNOWN",
  currentDayNumber: phased.attributes.currentDayNumber,
  startDate: phased.attributes.startDate,
});

/** A version together with its phased release. */
interface PhasedVersion {
  readonly versionString: string;
  readonly phased: AppleUtils.AppStoreVersionPhasedRelease;
}

const phasedVersionOf = async (
  version: AppleUtils.AppStoreVersion | null,
): Promise<PhasedVersion | null> => {
  const phased = version === null ? null : await version.getPhasedReleaseAsync();
  return version === null || phased === null
    ? null
    : { versionString: version.attributes.versionString, phased };
};

/** The state is ACTIVE or PAUSED: the version is on its way to all users. */
const isRamping = ({ phased }: PhasedVersion): boolean =>
  phased.attributes.phasedReleaseState === AppleUtils.PhasedReleaseState.ACTIVE ||
  phased.attributes.phasedReleaseState === AppleUtils.PhasedReleaseState.PAUSED;

/**
 * Find the phased release a command is about, or `null` when there is none. The
 * live version comes first while it is ramping: a newer version that already waits
 * for its own release must not hide it. Next comes one set up for an update that is
 * not out yet, and last the finished one of the live version.
 */
const findPhasedVersion = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  platform: AppleUtils.Platform,
) =>
  Effect.gen(function* () {
    const app = yield* getApp(ctx, appId);
    return yield* wrapConnect("apple-get-phased-release", async () => {
      const live = await phasedVersionOf(await app.getLiveAppStoreVersionAsync({ platform }));
      if (live !== null && isRamping(live)) {
        return live;
      }
      return (
        (await phasedVersionOf(await app.getPendingReleaseAppStoreVersionAsync({ platform }))) ??
        (await phasedVersionOf(await app.getInReviewAppStoreVersionAsync({ platform }))) ??
        (await phasedVersionOf(await app.getEditAppStoreVersionAsync({ platform }))) ??
        live
      );
    });
  });

/**
 * Start a phased (staged) release for the version that goes out next: the one
 * awaiting release, in review, or being prepared. A live version already went to
 * everyone, so without a next version its phased release is only reported.
 * Idempotent.
 */
export const startRollout = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  platform: AppleUtils.Platform,
) =>
  Effect.gen(function* () {
    const app = yield* getApp(ctx, appId);
    const next = yield* wrapConnect(
      "apple-resolve-rollout-version",
      async () =>
        (await app.getPendingReleaseAppStoreVersionAsync({ platform })) ??
        (await app.getInReviewAppStoreVersionAsync({ platform })) ??
        (await app.getEditAppStoreVersionAsync({ platform })),
    );
    const existing = yield* wrapConnect("apple-get-phased-release", async () =>
      phasedVersionOf(next ?? (await app.getLiveAppStoreVersionAsync({ platform }))),
    );
    if (existing !== null) {
      return toView(existing.versionString, existing.phased);
    }
    if (next === null) {
      return yield* new AppStoreError({
        message:
          "No App Store version is waiting to go out. A phased release is set up on an update before its release: create one with `app-store version create`, then run `app-store rollout start` again.",
      });
    }
    const phased = yield* wrapConnect("apple-create-phased-release", async () =>
      next.createPhasedReleaseAsync({
        state: AppleUtils.PhasedReleaseState.ACTIVE,
      }),
    );
    return toView(next.attributes.versionString, phased);
  });

/** Report the phased release status, or `null` when none is configured. */
export const rolloutStatus = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  platform: AppleUtils.Platform,
) =>
  findPhasedVersion(ctx, appId, platform).pipe(
    Effect.map((found) => (found === null ? null : toView(found.versionString, found.phased))),
  );

const transitionRollout =
  (
    step: string,
    apply: (
      phased: AppleUtils.AppStoreVersionPhasedRelease,
    ) => Promise<AppleUtils.AppStoreVersionPhasedRelease>,
  ) =>
  (ctx: AppleUtils.RequestContext, appId: string, platform: AppleUtils.Platform) =>
    Effect.gen(function* () {
      const found = yield* findPhasedVersion(ctx, appId, platform);
      if (found === null) {
        return yield* new AppStoreError({
          message:
            "No phased release is configured. Start one with `app-store rollout start` before the update is released.",
        });
      }
      const updated = yield* wrapConnect(step, async () => apply(found.phased));
      return toView(found.versionString, updated);
    });

/** Pause an active phased release. */
export const pauseRollout = transitionRollout("apple-pause-phased-release", async (phased) =>
  phased.pauseAsync(),
);

/** Resume a paused phased release. */
export const resumeRollout = transitionRollout("apple-resume-phased-release", async (phased) =>
  phased.resumeAsync(),
);

/** Complete a phased release immediately (release to 100% of users now). */
export const completeRollout = transitionRollout("apple-complete-phased-release", async (phased) =>
  phased.completeAsync(),
);
