/** The version, review and phased-release steps that move an App Store version towards release. */
import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { submitForReview } from "./app-store-review";
import { completeRollout, pauseRollout, rolloutStatus, startRollout } from "./app-store-rollout";
import { ensureVersion, setVersion } from "./app-store-versions";

const ctx = {} as RequestContext;
const { IOS, MAC_OS } = AppleUtils.Platform;

/** Every write that reached Apple, in order. */
const writes: string[] = [];

interface FakePhasedRelease {
  readonly attributes: { readonly phasedReleaseState: string };
  readonly pauseAsync: () => Promise<FakePhasedRelease>;
  readonly completeAsync: () => Promise<FakePhasedRelease>;
}

const phasedRelease = (version: string, phasedReleaseState: string): FakePhasedRelease => ({
  attributes: { phasedReleaseState },
  pauseAsync: async () => {
    writes.push(`pause ${version}`);
    return phasedRelease(version, "PAUSED");
  },
  completeAsync: async () => {
    writes.push(`complete ${version}`);
    return phasedRelease(version, "COMPLETE");
  },
});

const makeVersion = (versionString: string, phasedState?: string): object => ({
  id: "version-1",
  attributes: { versionString, platform: "IOS", appVersionState: "PREPARE_FOR_SUBMISSION" },
  updateAsync: async (attributes: { readonly versionString?: string }) => {
    writes.push(`update ${JSON.stringify(attributes)}`);
    return makeVersion(attributes.versionString ?? versionString);
  },
  updateBuildAsync: async ({ buildId }: { readonly buildId: string }) => {
    writes.push(`attach ${buildId} to ${versionString}`);
    return makeVersion(versionString);
  },
  getPhasedReleaseAsync: async () =>
    phasedState === undefined ? null : phasedRelease(versionString, phasedState),
  createPhasedReleaseAsync: async ({ state }: { readonly state: string }) => {
    writes.push(`start ${versionString}`);
    return phasedRelease(versionString, state);
  },
});

const makeSubmission = (state: string, itemStates: readonly string[] = []) => ({
  id: "submission-1",
  attributes: { state },
  getReviewSubmissionItemsAsync: async () =>
    itemStates.map((itemState) => ({
      attributes: { state: itemState },
      resolveAsync: async () => {
        writes.push(`resolve ${itemState}`);
      },
    })),
  submitForReviewAsync: async () => {
    writes.push("submit");
  },
});

const givenApp = (slots: {
  readonly editable?: object;
  readonly inReview?: object;
  readonly pending?: object;
  readonly live?: object;
  readonly submission?: object;
}) =>
  vi.spyOn(AppleUtils.App, "infoAsync").mockResolvedValue({
    getEditAppStoreVersionAsync: async () => slots.editable ?? null,
    getInReviewAppStoreVersionAsync: async () => slots.inReview ?? null,
    getPendingReleaseAppStoreVersionAsync: async () => slots.pending ?? null,
    getLiveAppStoreVersionAsync: async () => slots.live ?? null,
    getInProgressReviewSubmissionAsync: async () => slots.submission ?? null,
    createVersionAsync: async ({ versionString }: { readonly versionString: string }) => {
      writes.push(`create ${versionString}`);
      return makeVersion(versionString);
    },
  } as unknown as AppleUtils.App);

const givenBuilds = (...builds: readonly object[]) =>
  vi.spyOn(AppleUtils.Build, "getAsync").mockResolvedValue(builds as unknown as AppleUtils.Build[]);

beforeEach(() => {
  writes.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe(ensureVersion, () => {
  it.effect("creates the version when none is editable", () =>
    Effect.gen(function* () {
      givenApp({});
      const version = yield* ensureVersion(ctx, "app-1", "1.2.0", IOS);
      expect(version.versionString).toBe("1.2.0");
      expect(writes).toStrictEqual(["create 1.2.0"]);
    }),
  );

  it.effect("returns the editable version unchanged when it already has that string", () =>
    Effect.gen(function* () {
      givenApp({ editable: makeVersion("1.2.0") });
      const version = yield* ensureVersion(ctx, "app-1", "1.2.0", IOS);
      expect(version).toStrictEqual({
        id: "version-1",
        versionString: "1.2.0",
        platform: "IOS",
        state: "PREPARE_FOR_SUBMISSION",
      });
      expect(writes).toStrictEqual([]);
    }),
  );

  it.effect("reports the new version string after a rename", () =>
    Effect.gen(function* () {
      givenApp({ editable: makeVersion("1.2.0") });
      const version = yield* ensureVersion(ctx, "app-1", "1.3.0", IOS);
      expect(version.versionString).toBe("1.3.0");
      expect(writes).toStrictEqual(['update {"versionString":"1.3.0"}']);
    }),
  );
});

describe(setVersion, () => {
  it.effect("looks a build number up in the platform and version it is attached to", () =>
    Effect.gen(function* () {
      givenApp({ editable: makeVersion("1.2.0") });
      const getBuilds = givenBuilds({ id: "build-mac" });
      yield* setVersion(ctx, "app-1", MAC_OS, { buildVersion: "42" });
      expect(getBuilds).toHaveBeenCalledWith(ctx, {
        query: {
          filter: {
            app: "app-1",
            version: "42",
            "preReleaseVersion.version": "1.2.0",
            "preReleaseVersion.platform": "MAC_OS",
          },
          sort: "-uploadedDate",
          limit: 10,
        },
        autoPaginate: false,
      });
      expect(writes).toStrictEqual(["attach build-mac to 1.2.0"]);
    }),
  );

  it.effect("looks in the new version on a rename, and attaches the build after it", () =>
    Effect.gen(function* () {
      givenApp({ editable: makeVersion("1.2.0") });
      const getBuilds = givenBuilds({ id: "build-1" });
      yield* setVersion(ctx, "app-1", IOS, { buildVersion: "1", versionString: "1.3.0" });
      expect(getBuilds.mock.calls[0]?.[1]?.query?.filter).toMatchObject({
        "preReleaseVersion.version": "1.3.0",
      });
      expect(writes).toStrictEqual(['update {"versionString":"1.3.0"}', "attach build-1 to 1.3.0"]);
    }),
  );

  it.effect("changes nothing when the build number does not exist there", () =>
    Effect.gen(function* () {
      givenApp({ editable: makeVersion("1.2.0") });
      givenBuilds();
      const error = yield* Effect.flip(
        setVersion(ctx, "app-1", IOS, { buildVersion: "42", versionString: "1.3.0" }),
      );
      expect(error.message).toBe(
        "No uploaded build with version 42 found for version 1.3.0 on IOS.",
      );
      expect(writes).toStrictEqual([]);
    }),
  );
});

describe(submitForReview, () => {
  it.effect("resolves the rejected items and submits again after a rejection", () =>
    Effect.gen(function* () {
      givenApp({
        editable: makeVersion("1.2.0"),
        submission: makeSubmission("UNRESOLVED_ISSUES", [
          "REJECTED",
          "READY_FOR_REVIEW",
          "REMOVED",
        ]),
      });
      const result = yield* submitForReview(ctx, "app-1", IOS);
      expect(result).toStrictEqual({
        submissionId: "submission-1",
        versionString: "1.2.0",
        state: "WAITING_FOR_REVIEW",
        alreadyInProgress: false,
      });
      expect(writes).toStrictEqual(["resolve REJECTED", "submit"]);
    }),
  );

  it.effect("reports a submission that waits for review", () =>
    Effect.gen(function* () {
      givenApp({
        editable: makeVersion("1.2.0"),
        submission: makeSubmission("WAITING_FOR_REVIEW"),
      });
      const result = yield* submitForReview(ctx, "app-1", IOS);
      expect(result).toMatchObject({ versionString: "1.2.0", alreadyInProgress: true });
      expect(writes).toStrictEqual([]);
    }),
  );

  it.effect("reports a submission in review, when no version is editable", () =>
    Effect.gen(function* () {
      givenApp({ inReview: makeVersion("1.2.0"), submission: makeSubmission("IN_REVIEW") });
      const result = yield* submitForReview(ctx, "app-1", IOS);
      expect(result).toStrictEqual({
        submissionId: "submission-1",
        versionString: "1.2.0",
        state: "IN_REVIEW",
        alreadyInProgress: true,
      });
      expect(writes).toStrictEqual([]);
    }),
  );
});

describe(startRollout, () => {
  it.effect("targets the version being prepared, not the live one", () =>
    Effect.gen(function* () {
      givenApp({ live: makeVersion("1.0.0", "COMPLETE"), editable: makeVersion("1.1.0") });
      const view = yield* startRollout(ctx, "app-1", IOS);
      expect(view).toMatchObject({ versionString: "1.1.0", state: "ACTIVE" });
      expect(writes).toStrictEqual(["start 1.1.0"]);
    }),
  );

  it.effect("returns the running release when no other version is on its way", () =>
    Effect.gen(function* () {
      givenApp({ live: makeVersion("1.1.0", "ACTIVE") });
      const view = yield* startRollout(ctx, "app-1", IOS);
      expect(view).toMatchObject({ versionString: "1.1.0", state: "ACTIVE" });
      expect(writes).toStrictEqual([]);
    }),
  );

  it.effect("fails instead of starting one on a live version", () =>
    Effect.gen(function* () {
      givenApp({ live: makeVersion("1.0.0") });
      const error = yield* Effect.flip(startRollout(ctx, "app-1", IOS));
      expect(error.message).toContain("No App Store version is waiting to go out.");
      expect(writes).toStrictEqual([]);
    }),
  );
});

describe("the phased release the other rollout commands act on", () => {
  it.effect("is the running one of the live version, even with a newer version pending", () =>
    Effect.gen(function* () {
      givenApp({ live: makeVersion("1.1.0", "ACTIVE"), pending: makeVersion("1.2.0", "INACTIVE") });
      yield* pauseRollout(ctx, "app-1", IOS);
      yield* completeRollout(ctx, "app-1", IOS);
      expect(writes).toStrictEqual(["pause 1.1.0", "complete 1.1.0"]);
    }),
  );

  it.effect("is the one set up on the next version, once the live one is complete", () =>
    Effect.gen(function* () {
      givenApp({
        live: makeVersion("1.0.0", "COMPLETE"),
        editable: makeVersion("1.1.0", "ACTIVE"),
      });
      const view = yield* rolloutStatus(ctx, "app-1", IOS);
      expect(view?.versionString).toBe("1.1.0");
    }),
  );

  it.effect("is the finished one of the live version, when nothing newer has one", () =>
    Effect.gen(function* () {
      givenApp({ live: makeVersion("1.0.0", "COMPLETE"), editable: makeVersion("1.1.0") });
      const view = yield* rolloutStatus(ctx, "app-1", IOS);
      expect(view).toMatchObject({ versionString: "1.0.0", state: "COMPLETE" });
    }),
  );
});
