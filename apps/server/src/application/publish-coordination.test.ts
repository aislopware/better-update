import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import { Conflict, NotFound } from "../errors";
import { BranchRepo, ProjectRepo, UpdateRepo } from "../repositories";
import { publishUpdate, republishUpdate } from "./publish-coordination";

import type { RepublishSourceUpdate } from "../durable-objects/publish-types";
import type { UpdateModel } from "../models";
import type { UpdateGroupMember, UpdateRepository } from "../repositories/updates";

const baseUpdate: UpdateModel = {
  id: "update-1",
  branchId: "branch-1",
  runtimeVersion: "1.0.0",
  platform: "ios",
  message: "hello",
  metadataJson: "{}",
  extraJson: null,
  groupId: "group-1",
  rolloutPercentage: 100,
  isRollback: false,
  signature: null,
  certificateChain: null,
  manifestBody: null,
  directiveBody: null,
  fingerprintHash: null,
  gitCommit: null,
  gitDirty: false,
  isEmbedded: false,
  totalAssetSize: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
};

// The single newest served row the clock-skew guard reads (findLatestServedRow).
interface LatestRow {
  manifestBody: string | null;
  directiveBody: string | null;
  createdAt: string;
}

interface Spy {
  insertCalls: { isEmbedded: boolean | undefined; id: string | undefined }[];
  // The created_at the coordinator stamped each insert() row with.
  insertedAt: (string | undefined)[];
  batches: Parameters<UpdateRepository["insertBatch"]>[0]["updates"][];
  findByIdCalls: string[];
  // The row findById should return for a pinned-id pre-check; null = NotFound.
  existingById: UpdateModel | null;
  // When true, insert() rejects with the typed Conflict the repo raises on a
  // PRIMARY KEY collision.
  insertConflict: boolean;
  // The row findLatestServedRow returns for the clock-skew guard; null = empty
  // tuple (first publish), the default.
  latest: LatestRow | null;
  // Rows already stored under the group id of the publish.
  group: UpdateGroupMember[];
}

const makeSpy = (overrides?: Partial<Spy>): Spy => ({
  insertCalls: [],
  insertedAt: [],
  batches: [],
  findByIdCalls: [],
  existingById: null,
  insertConflict: false,
  latest: null,
  group: [],
  ...overrides,
});

const makeRepos = (spy: Spy) => {
  const updateRepo = UpdateRepo.of({
    insert: (params) => {
      spy.insertCalls.push({ isEmbedded: params.isEmbedded, id: params.id });
      spy.insertedAt.push(params.createdAt);
      return spy.insertConflict
        ? Effect.fail(new Conflict({ message: `An update with id "${params.id}" already exists` }))
        : Effect.succeed({
            ...baseUpdate,
            ...(params.id === undefined ? {} : { id: params.id }),
          });
    },
    insertBatch: (params) => {
      spy.batches.push(params.updates);
      if (spy.insertConflict) {
        return Effect.fail(new Conflict({ message: "An update with that id already exists" }));
      }
      return Effect.succeed(
        params.updates.map((update, index) => ({
          ...baseUpdate,
          id: `republished-${index}`,
          branchId: params.branchId,
          platform: update.platform,
          runtimeVersion: update.runtimeVersion,
          manifestBody: update.manifestBody,
          directiveBody: update.directiveBody,
        })),
      );
    },
    listByProjectAndFingerprint: () => Effect.succeed([]),
    findByProject: () => Effect.succeed({ items: [], total: 0 }),
    findById: (params) => {
      spy.findByIdCalls.push(params.id);
      return spy.existingById === null
        ? Effect.fail(new NotFound({ message: "Update not found" }))
        : Effect.succeed(spy.existingById);
    },
    findByGroupId: () => Effect.succeed([]),
    findGroupMembers: () => Effect.succeed(spy.group),
    findAssetsByUpdateId: () => Effect.succeed([]),
    findLaunchAssetHashByUpdateId: () => Effect.succeed(null),
    findLatestLaunchAssetHash: () => Effect.succeed(null),
    findLatestServedRow: () => Effect.succeed(spy.latest),
    listPatchBases: () => Effect.succeed([]),
    findReapableUpdates: () => Effect.succeed([]),
    findAssetHashesForUpdates: () => Effect.succeed([]),
    claimUnlinkedAssets: () => Effect.succeed([]),
    claimUnlinkedAssetPage: () => Effect.succeed({ r2Keys: [], nextAfterHash: undefined }),
    deleteUpdateRows: () => Effect.succeed({ updatesDeleted: 0 }),
    findSurvivingUpdateIdsByProject: () => Effect.succeed([]),
    findServableUpdateIdsForBranches: () => Effect.succeed([]),
    findPatchBaseUpdateIdsByProject: () => Effect.succeed([]),
    updateRollout: () => Effect.succeed({ updated: true, newerLiveId: null, newerId: null }),
    hasActiveRollout: () => Effect.succeed(false),
  });

  const projectRepo = ProjectRepo.of({
    bumpLastActivityByBranch: () => Effect.void,
  } as never);

  // "branch-1" and "branch-staging" share a project; "branch-foreign" does not.
  const branchRepo = BranchRepo.of({
    findById: ({ id }: { readonly id: string }) =>
      Effect.succeed({
        id,
        projectId: id === "branch-foreign" ? "project-2" : "project-1",
        name: id.replace("branch-", ""),
        isBuiltin: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
  } as never);

  return { updateRepo, projectRepo, branchRepo };
};

interface PublishParams {
  readonly isEmbedded: boolean;
  readonly id?: string;
  readonly manifestBody?: string | null;
  readonly directiveBody?: string | null;
  readonly isRollback?: boolean;
}

const operation = (params: PublishParams) => ({
  branchId: "branch-1",
  runtimeVersion: "1.0.0",
  platform: "ios" as const,
  message: "hello",
  metadataJson: "{}",
  extraJson: null,
  groupId: "group-1",
  rolloutPercentage: 100,
  isRollback: params.isRollback ?? false,
  signature: null,
  certificateChain: null,
  manifestBody: params.manifestBody ?? null,
  directiveBody: params.directiveBody ?? null,
  fingerprintHash: null,
  gitCommit: null,
  gitDirty: false,
  isEmbedded: params.isEmbedded,
  ...(params.id === undefined ? {} : { id: params.id }),
  assets: [],
  conflictMessage: "conflict",
});

// The server clock in every test: after the default live row below.
const NOW = "2026-06-01T00:00:00.000Z";
const atNow = <Value, Err, Req>(effect: Effect.Effect<Value, Err, Req>) =>
  Effect.andThen(TestClock.setTime(Date.parse(NOW)), effect);

const run = (spy: Spy, params: PublishParams) => {
  const { updateRepo, projectRepo, branchRepo } = makeRepos(spy);
  return atNow(publishUpdate(operation(params))).pipe(
    Effect.provideService(BranchRepo, branchRepo),
    Effect.provideService(UpdateRepo, updateRepo),
    Effect.provideService(ProjectRepo, projectRepo),
  );
};

const republishSource = (override: Partial<RepublishSourceUpdate>): RepublishSourceUpdate => ({
  runtimeVersion: "1.0.0",
  platform: "ios",
  message: "m",
  metadataJson: "{}",
  extraJson: null,
  signature: null,
  certificateChain: null,
  manifestBody: null,
  directiveBody: null,
  fingerprintHash: null,
  assets: [],
  ...override,
});

const runRepublishAll = (
  spy: Spy,
  updates: readonly Partial<RepublishSourceUpdate>[],
  rolloutPercentage = 100,
) => {
  const { updateRepo, projectRepo, branchRepo } = makeRepos(spy);
  return atNow(
    republishUpdate({
      branchId: "branch-1",
      message: null,
      rolloutPercentage,
      updates: updates.map(republishSource),
      conflictMessage: "rollout in progress",
    }),
  ).pipe(
    Effect.provideService(BranchRepo, branchRepo),
    Effect.provideService(UpdateRepo, updateRepo),
    Effect.provideService(ProjectRepo, projectRepo),
  );
};

const runRepublish = (spy: Spy, update: Partial<RepublishSourceUpdate>) =>
  runRepublishAll(spy, [update]);

// A signed manifest body carrying a specific createdAt (commitTime).
const signedManifest = (createdAt: string) => JSON.stringify({ id: "u", createdAt });

// A rollback directive body carrying a specific parameters.commitTime.
const directive = (commitTime: string) =>
  JSON.stringify({ type: "rollBackToEmbedded", parameters: { commitTime } });

const signedLatest = (createdAt: string): LatestRow => ({
  manifestBody: signedManifest(createdAt),
  directiveBody: null,
  createdAt,
});

describe("publishUpdate -- embedded baseline", () => {
  it.effect("inserts with is_embedded when isEmbedded=true", () =>
    Effect.gen(function* () {
      const spy = makeSpy();
      const result = yield* run(spy, {
        isEmbedded: true,
        id: "11111111-1111-1111-1111-111111111111",
      });
      expect(result.ok).toBe(true);
      expect(spy.insertCalls).toStrictEqual([
        { isEmbedded: true, id: "11111111-1111-1111-1111-111111111111" },
      ]);
    }),
  );

  it.effect("inserts is_embedded=false otherwise", () =>
    Effect.gen(function* () {
      const spy = makeSpy();
      const result = yield* run(spy, { isEmbedded: false });
      expect(result.ok).toBe(true);
      expect(spy.insertCalls).toStrictEqual([{ isEmbedded: false, id: undefined }]);
    }),
  );

  it.effect("re-registers the SAME embedded id for the SAME tuple idempotently (no conflict)", () =>
    Effect.gen(function* () {
      const pinnedId = "22222222-2222-2222-2222-222222222222";
      // An existing embedded row under the same (branch, rtv, platform).
      const spy = makeSpy({
        existingById: {
          ...baseUpdate,
          id: pinnedId,
          branchId: "branch-1",
          runtimeVersion: "1.0.0",
          platform: "ios",
          isEmbedded: true,
        },
      });
      const result = yield* run(spy, { isEmbedded: true, id: pinnedId });

      expect(result.ok).toBe(true);
      expect(spy.insertCalls).toStrictEqual([{ isEmbedded: true, id: pinnedId }]);
    }),
  );

  it.effect("rejects an embedded id that belongs to an OTA update of the same tuple", () =>
    Effect.gen(function* () {
      const pinnedId = "22222222-2222-2222-2222-222222222222";
      const spy = makeSpy({ existingById: { ...baseUpdate, id: pinnedId, isEmbedded: false } });
      const result = yield* run(spy, { isEmbedded: true, id: pinnedId });

      expect(result).toMatchObject({
        ok: false,
        message: expect.stringContaining("already in use"),
      });
      expect(spy.insertCalls).toStrictEqual([]);
    }),
  );

  it.effect(
    "rejects an embedded id already bound to a DIFFERENT tuple with a Conflict (no override)",
    () =>
      Effect.gen(function* () {
        const pinnedId = "33333333-3333-3333-3333-333333333333";
        // The id already exists under a DIFFERENT branch (e.g. another project).
        const spy = makeSpy({
          existingById: {
            ...baseUpdate,
            id: pinnedId,
            branchId: "branch-foreign",
            runtimeVersion: "1.0.0",
            platform: "ios",
            isEmbedded: true,
          },
        });
        const result = yield* run(spy, { isEmbedded: true, id: pinnedId });

        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.message).toContain("already in use");
        }
        // No override + no insert attempted for the colliding id.
        expect(spy.insertCalls).toStrictEqual([]);
      }),
  );

  it.effect("maps a non-embedded pinned-id PK collision (insert Conflict) to a clean failure", () =>
    Effect.gen(function* () {
      const pinnedId = "44444444-4444-4444-4444-444444444444";
      const spy = makeSpy({ insertConflict: true });
      const result = yield* run(spy, { isEmbedded: false, id: pinnedId });

      // The non-embedded path does NOT pre-check; the repo raises a typed
      // Conflict on the PK collision, which publishUpdate converts to a clean
      // failure (→ 409) instead of a defect (→ 500).
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toContain("already exists");
      }
      expect(spy.insertCalls).toStrictEqual([{ isEmbedded: false, id: pinnedId }]);
    }),
  );
});

describe("publishUpdate -- update group", () => {
  const member = { id: "update-0", branchId: "branch-1", platform: "ios", runtimeVersion: "1.0.0" };

  it.effect.each([
    ["on another branch", { branchId: "branch-2", platform: "android" }, "another branch"],
    ["with the same platform and runtime version", {}, "ios and runtime version 1.0.0"],
  ] as const)("refuses a group that has an update %s", ([, override, message]) =>
    Effect.gen(function* () {
      const spy = makeSpy({ group: [{ ...member, platform: "ios", ...override }] });
      const result = yield* run(spy, { isEmbedded: false });
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining(message) });
      expect(spy.insertCalls).toStrictEqual([]);
    }),
  );

  it.effect("accepts the group's other platform, and another runtime version", () =>
    Effect.gen(function* () {
      const spy = makeSpy({
        group: [
          { ...member, platform: "android" },
          { ...member, platform: "ios", runtimeVersion: "2.0.0" },
        ],
      });
      const result = yield* run(spy, { isEmbedded: false });
      expect(result.ok).toBe(true);
    }),
  );

  it.effect("lets an embedded baseline replace itself within its group", () =>
    Effect.gen(function* () {
      const id = "77777777-7777-4777-8777-777777777777";
      const spy = makeSpy({ group: [{ ...member, platform: "ios", id }] });
      const result = yield* run(spy, { isEmbedded: true, id });
      expect(result.ok).toBe(true);
    }),
  );
});

describe("publishUpdate -- clock-skew guard (precomputed path)", () => {
  it.effect("rejects a signed publish whose manifest createdAt is OLDER than the live update", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-05-10T00:00:00.000Z") });
      const result = yield* run(spy, {
        isEmbedded: false,
        manifestBody: signedManifest("2026-05-01T00:00:00.000Z"),
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toContain("Clock skew");
      }
      // The stale signed update must NOT be inserted.
      expect(spy.insertCalls).toStrictEqual([]);
    }),
  );

  it.effect("rejects a signed publish whose manifest createdAt EQUALS the live update", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-05-10T00:00:00.000Z") });
      const result = yield* run(spy, {
        isEmbedded: false,
        manifestBody: signedManifest("2026-05-10T00:00:00.000Z"),
      });
      expect(result.ok).toBe(false);
      expect(spy.insertCalls).toStrictEqual([]);
    }),
  );

  it.effect("allows a signed publish whose manifest createdAt is NEWER than the live update", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-05-10T00:00:00.000Z") });
      const result = yield* run(spy, {
        isEmbedded: false,
        manifestBody: signedManifest("2026-05-11T00:00:00.000Z"),
      });
      expect(result.ok).toBe(true);
      expect(spy.insertCalls).toStrictEqual([{ isEmbedded: false, id: undefined }]);
    }),
  );

  it.effect("rejects a rollback directive whose commitTime is OLDER than the live update", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-05-10T00:00:00.000Z") });
      // A directive is served verbatim too; the device orders it by its
      // parameters.commitTime, so the guard applies to the directive path.
      const result = yield* run(spy, {
        isEmbedded: false,
        directiveBody: directive("2026-05-01T00:00:00.000Z"),
      });
      expect(result.ok).toBe(false);
      expect(spy.insertCalls).toStrictEqual([]);
    }),
  );

  it.effect("rejects a signed publish that loses to a live ROLLBACK directive", () =>
    Effect.gen(function* () {
      // The newest served row is a directive (commitTime 05-10); a signed update
      // dated 05-01 would never be selected over it on-device.
      const spy = makeSpy({
        latest: {
          manifestBody: null,
          directiveBody: directive("2026-05-10T00:00:00.000Z"),
          createdAt: "2026-05-10T00:00:00.000Z",
        },
      });
      const result = yield* run(spy, {
        isEmbedded: false,
        manifestBody: signedManifest("2026-05-01T00:00:00.000Z"),
      });
      expect(result.ok).toBe(false);
      expect(spy.insertCalls).toStrictEqual([]);
    }),
  );

  it.effect("allows the first signed publish for a tuple (no live update)", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: null });
      const result = yield* run(spy, {
        isEmbedded: false,
        manifestBody: signedManifest("2026-05-01T00:00:00.000Z"),
      });
      expect(result.ok).toBe(true);
    }),
  );

  it.effect(
    "compares against an UNSIGNED live update's DB created_at (servedCreatedAt) and rejects an older signed publish",
    () =>
      Effect.gen(function* () {
        // Latest is unsigned: its served commitTime is the DB created_at.
        const spy = makeSpy({
          latest: {
            manifestBody: null,
            directiveBody: null,
            createdAt: "2026-05-10T00:00:00.000Z",
          },
        });
        const result = yield* run(spy, {
          isEmbedded: false,
          manifestBody: signedManifest("2026-05-09T00:00:00.000Z"),
        });
        expect(result.ok).toBe(false);
        expect(spy.insertCalls).toStrictEqual([]);
      }),
  );

  it.effect("stamps an UNSIGNED publish with the server clock when the live update is older", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-05-10T00:00:00.000Z") });
      const result = yield* run(spy, { isEmbedded: false, manifestBody: null });
      expect(result.ok).toBe(true);
      expect(spy.insertedAt).toStrictEqual([NOW]);
    }),
  );

  // Otherwise the rollback stays the newest row for good, and the fix published
  // after it reports success but reaches nobody.
  it.effect("stamps an UNSIGNED publish just after a live rollback from a fast clock", () =>
    Effect.gen(function* () {
      const spy = makeSpy({
        latest: {
          manifestBody: null,
          directiveBody: directive("2026-06-01T00:10:00.000Z"),
          createdAt: "2026-06-01T00:10:00.000Z",
        },
      });
      const result = yield* run(spy, { isEmbedded: false });
      expect(result.ok).toBe(true);
      expect(spy.insertedAt).toStrictEqual(["2026-06-01T00:10:00.001Z"]);
    }),
  );

  it.effect("lets the server stamp a rollback sent without a directive body", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-06-05T00:00:00.000Z") });
      const result = yield* run(spy, { isEmbedded: false, isRollback: true });
      expect(result.ok).toBe(true);
      expect(spy.insertedAt).toStrictEqual(["2026-06-05T00:00:00.001Z"]);
    }),
  );

  // Older servers stored these dates as sent. D1 sorts them as text, above rows
  // that are newer in time.
  describe.each(["2026-06-01T06:00:00.000+07:00", "Sun, 31 May 2026 23:00:00 GMT"])(
    "live row dated %s",
    (createdAt) => {
      it.effect.each([
        ["an unsigned publish", null],
        ["a signed publish", signedManifest(NOW)],
      ] as const)("refuses %s, which would never be served", ([, manifestBody]) =>
        Effect.gen(function* () {
          const spy = makeSpy({ latest: signedLatest(createdAt) });
          const result = yield* run(spy, { isEmbedded: false, manifestBody });
          expect(result).toMatchObject({
            ok: false,
            message: expect.stringContaining(`invalid date (${createdAt})`),
          });
          expect(spy.insertCalls).toStrictEqual([]);
        }),
      );

      it.effect("refuses an unsigned copy", () =>
        Effect.gen(function* () {
          const spy = makeSpy({ latest: signedLatest(createdAt) });
          const result = yield* runRepublish(spy, {});
          expect(result).toMatchObject({
            ok: false,
            message: expect.stringContaining("invalid date"),
          });
          expect(spy.batches).toStrictEqual([]);
        }),
      );
    },
  );

  it.effect("publishes over a non-canonical live row that already sorts below", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-05-31T17:00:00.000+07:00") });
      const result = yield* run(spy, { isEmbedded: false });
      expect(result.ok).toBe(true);
      expect(spy.insertedAt).toStrictEqual([NOW]);
    }),
  );

  it.effect("refuses a rollback stamped more than a day ahead of the server clock", () =>
    Effect.gen(function* () {
      const spy = makeSpy();
      const result = yield* run(spy, {
        isEmbedded: false,
        directiveBody: directive("2027-06-01T00:00:00.000Z"),
      });
      expect(result).toMatchObject({
        ok: false,
        message: expect.stringContaining("ahead of the server clock"),
      });
      expect(spy.insertCalls).toStrictEqual([]);
    }),
  );

  it.effect("accepts a rollback from a clock that is a little fast", () =>
    Effect.gen(function* () {
      const spy = makeSpy();
      const result = yield* run(spy, {
        isEmbedded: false,
        directiveBody: directive("2026-06-01T00:10:00.000Z"),
      });
      expect(result.ok).toBe(true);
    }),
  );

  it.effect("exempts an embedded-baseline publish from the guard", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-05-10T00:00:00.000Z") });
      const result = yield* run(spy, {
        isEmbedded: true,
        id: "55555555-5555-5555-5555-555555555555",
        manifestBody: signedManifest("2026-05-01T00:00:00.000Z"),
      });
      expect(result.ok).toBe(true);
    }),
  );
});

describe("republishUpdate -- clock-skew guard", () => {
  it.effect(
    "rejects a signed republish not strictly newer than the destination's live update",
    () =>
      Effect.gen(function* () {
        const spy = makeSpy({ latest: signedLatest("2026-05-10T00:00:00.000Z") });
        const result = yield* runRepublish(spy, {
          manifestBody: signedManifest("2026-05-01T00:00:00.000Z"),
          signature: "sig",
          certificateChain: "cert",
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.message).toContain("Clock skew");
        }
        // The promoted update must NOT be inserted.
        expect(spy.batches).toStrictEqual([]);
      }),
  );

  it.effect("allows a signed republish strictly newer than the destination's live update", () =>
    Effect.gen(function* () {
      const spy = makeSpy({ latest: signedLatest("2026-05-10T00:00:00.000Z") });
      const result = yield* runRepublish(spy, {
        manifestBody: signedManifest("2026-05-11T00:00:00.000Z"),
        signature: "sig",
        certificateChain: "cert",
      });
      expect(result.ok).toBe(true);
      expect(spy.batches).toHaveLength(1);
    }),
  );

  it.effect("stamps UNSIGNED copies after a live update from a fast clock, without a tie", () =>
    Effect.gen(function* () {
      const spy = makeSpy({
        latest: { ...signedLatest("2026-06-01T00:10:00.000Z"), createdAt: NOW },
      });
      const result = yield* runRepublishAll(spy, [{}, {}]);
      expect(result.ok).toBe(true);
      expect(spy.batches[0]?.map((update) => update.createdAt)).toStrictEqual([
        "2026-06-01T00:10:00.001Z",
        "2026-06-01T00:10:00.002Z",
      ]);
    }),
  );
});

describe("signed manifest ids", () => {
  const signedId = "66666666-6666-4666-8666-666666666666";
  const signed = {
    isEmbedded: false,
    id: signedId,
    manifestBody: signedManifest("2026-05-11T00:00:00.000Z"),
  };
  const heldBy = (branchId: string) =>
    makeSpy({ existingById: { ...baseUpdate, id: signedId, branchId } });

  it.effect("says a manifest published again on its own branch is already live", () =>
    Effect.gen(function* () {
      const spy = heldBy("branch-1");
      // Also not newer than itself: the id message must win over "Clock skew".
      spy.latest = signedLatest("2026-05-11T00:00:00.000Z");
      const result = yield* run(spy, signed);
      expect(result).toMatchObject({
        ok: false,
        message: expect.stringContaining(`Update ${signedId} is already live on branch 1`),
      });
      expect(spy.insertCalls).toStrictEqual([]);
    }),
  );

  it.effect("names the branch that holds the id, and the way forward", () =>
    Effect.gen(function* () {
      const result = yield* run(heldBy("branch-staging"), signed);
      expect(result).toMatchObject({
        ok: false,
        message: expect.stringMatching(
          /already exists on branch staging.*update promote <id> --channel <name> --private-key-path <pem>.*point the channel at that branch/u,
        ),
      });
    }),
  );

  it.effect("does not describe an update of another project", () =>
    Effect.gen(function* () {
      const result = yield* run(heldBy("branch-foreign"), signed);
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("in use") });
      expect(result).not.toMatchObject({ message: expect.stringContaining("branch") });
    }),
  );

  it.effect("refuses a signed copy that reuses the source's id", () =>
    Effect.gen(function* () {
      const spy = heldBy("branch-staging");
      const result = yield* runRepublish(spy, {
        id: signedId,
        manifestBody: signed.manifestBody,
      });
      expect(result).toMatchObject({
        ok: false,
        message: expect.stringContaining("already exists on branch staging"),
      });
      expect(spy.batches).toStrictEqual([]);
    }),
  );

  it.effect("stores a signed copy under its manifest id, at the requested rollout", () =>
    Effect.gen(function* () {
      const spy = makeSpy();
      const result = yield* runRepublishAll(
        spy,
        [{ id: signedId, manifestBody: signed.manifestBody }],
        10,
      );
      expect(result.ok).toBe(true);
      expect(spy.batches).toMatchObject([[{ id: signedId, rolloutPercentage: 10 }]]);
    }),
  );

  it.effect("turns an id collision during the batch insert into a clean failure", () =>
    Effect.gen(function* () {
      const result = yield* runRepublish(makeSpy({ insertConflict: true }), {
        id: signedId,
        manifestBody: signed.manifestBody,
      });
      expect(result).toMatchObject({
        ok: false,
        message: expect.stringContaining("already exists"),
      });
    }),
  );
});
