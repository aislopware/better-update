import { it } from "@effect/vitest";
import { Effect } from "effect";

import { AuthRequiredError, PartialCompletionError } from "../../lib/exit-codes";
import { makeInteractiveModeLayer } from "../../lib/interactive-mode";
import { makeOutputModeLayer } from "../../lib/output-mode";
import { retryOnceAfterLogin } from "../../lib/run-command";
import { failureError } from "../../lib/test-utils";
import { UpdateCommandError } from "./helpers";
import { revertBranchToEmbedded, revertBranchToPublished, revertGroup } from "./revert-plan";

import type { ConfigRuntimeResolution } from "../../application/config-runtime-versions";
import type { PlatformRuntimeVersions } from "../../lib/revert-target";
import type { ApiClient } from "../../services/api-client";
import type { RevertedRef, RollbackToEmbedded } from "./revert-execute";

interface Row {
  readonly id: string;
  readonly groupId: string;
  readonly platform: "ios" | "android";
  readonly runtimeVersion: string;
  readonly branchId: string;
  readonly message: string;
  readonly isRollback: boolean;
  readonly rolloutPercentage: number;
  readonly signature: string | null;
  readonly certificateChain: string | null;
  readonly manifestBody: string | null;
}

const row = (
  groupId: string,
  runtimeVersion: string,
  platform: Row["platform"] = "ios",
  extra: Partial<Row> = {},
): Row => ({
  id: `${groupId}_${platform}`,
  groupId,
  platform,
  runtimeVersion,
  branchId: "br_example",
  message: `msg ${groupId}`,
  isRollback: false,
  rolloutPercentage: 100,
  signature: null,
  certificateChain: null,
  manifestBody: null,
  ...extra,
});

interface FailRepublish {
  /** 0-based republish call that fails. */
  readonly at: number;
  readonly failure: Effect.Effect<never, unknown>;
}

/** Stub API: `rows` are the branch's updates, newest first; records republish payloads. */
const stubApi = (rows: readonly Row[], fail?: FailRepublish) => {
  const republished: Record<string, unknown>[] = [];
  const api = {
    updates: {
      list: () => Effect.succeed({ items: rows, total: rows.length, page: 1, limit: 100 }),
      getGroup: ({ params }: { readonly params: { readonly groupId: string } }) =>
        Effect.succeed({ items: rows.filter((entry) => entry.groupId === params.groupId) }),
      republish: ({ payload }: { readonly payload: Record<string, unknown> }) =>
        Effect.suspend(() => {
          const call = republished.length;
          republished.push(payload);
          if (fail?.at === call) {
            return fail.failure;
          }
          const sources = rows.filter(
            (entry) =>
              entry.id === payload["sourceUpdateId"] || entry.groupId === payload["sourceGroupId"],
          );
          return Effect.succeed({
            updates: sources.map((entry): Row =>
              Object.assign(structuredClone(entry), {
                id: `new_${entry.id}`,
                groupId: `grp_new_${String(call)}`,
              }),
            ),
          });
        }),
    },
    branches: {
      list: () =>
        Effect.succeed({
          items: [{ id: "br_example", name: "production" }],
          total: 1,
          page: 1,
          limit: 100,
        }),
    },
  } as unknown as ApiClient;
  return { api, republished };
};

/** Records each rollback-to-embedded's targets and reports every platform live. */
const embeddedStub = () => {
  const embedded: PlatformRuntimeVersions[] = [];
  const branchIds: string[] = [];
  const rollbackToEmbedded = (options: {
    readonly branchId: string;
    readonly targets: PlatformRuntimeVersions;
    readonly onCreated: (created: RevertedRef) => Effect.Effect<void>;
  }) =>
    Effect.gen(function* () {
      embedded.push(options.targets);
      branchIds.push(options.branchId);
      const platforms = (["ios", "android"] as const).filter(
        (platform) => options.targets[platform] !== undefined,
      );
      yield* Effect.forEach(
        platforms,
        (platform) =>
          options.onCreated({ platform, updateId: `dir_${platform}`, groupId: "grp_dir_new" }),
        { discard: true },
      );
      return { type: "embedded" as const };
    });
  return { embedded, branchIds, rollbackToEmbedded };
};

const config = (runtimeVersions: PlatformRuntimeVersions) => {
  const reads: number[] = [];
  return {
    reads,
    effect: Effect.sync((): ConfigRuntimeResolution => {
      reads.push(1);
      return { _tag: "Resolved", runtimeVersions };
    }),
  };
};

const branchRevert = (
  rows: readonly Row[],
  options: {
    readonly runtimeVersion?: string;
    readonly configRuntime: Effect.Effect<ConfigRuntimeResolution>;
    readonly platform?: "ios" | "android" | "all";
    readonly fail?: FailRepublish;
  },
) => {
  const { api, republished } = stubApi(rows, options.fail);
  const { embedded, rollbackToEmbedded } = embeddedStub();
  const run = revertBranchToPublished({
    api,
    projectId: "proj_example",
    branchId: "br_example",
    branchName: "production",
    platform: options.platform ?? "all",
    runtimeVersion: options.runtimeVersion,
    configRuntime: options.configRuntime,
    message: "revert",
    environment: "staging",
    rollbackToEmbedded,
  }).pipe(Effect.provide(makeOutputModeLayer(false)));
  return { run, republished, embedded };
};

// Newest first: the bad update is 5.1.9's latest; 5.1.8 shares the branch.
const twoRuntimes = [
  row("grp_919_bad", "5.1.9"),
  row("grp_918_b", "5.1.8"),
  row("grp_919_good", "5.1.9"),
  row("grp_918_a", "5.1.8"),
];

describe(revertBranchToPublished, () => {
  it.effect("reverts the newest group's runtime when the config agrees", () => {
    const { run, republished } = branchRevert(twoRuntimes, {
      configRuntime: config({ ios: "5.1.9" }).effect,
    });
    return Effect.gen(function* () {
      yield* run;
      expect(republished).toStrictEqual([
        { sourceGroupId: "grp_919_good", destinationBranchId: "br_example", message: "revert" },
      ]);
    });
  });

  it.effect("refuses when the checkout's runtime differs from the newest group's", () => {
    // Run from a 5.1.8 checkout while the bad update is on 5.1.9: reverting
    // 5.1.8 would roll back healthy devices and leave the bad update live.
    const { run, republished } = branchRevert(twoRuntimes, {
      configRuntime: config({ ios: "5.1.8" }).effect,
    });
    return Effect.gen(function* () {
      const error = failureError(yield* Effect.exit(run));
      expect(error).toBeInstanceOf(UpdateCommandError);
      expect(error?.message).toContain("is for runtime version 5.1.9");
      expect(error?.message).toContain("app config resolves 5.1.8");
      expect(error?.message).toContain("--runtime-version");
      expect(republished).toStrictEqual([]);
    });
  });

  it.effect("refuses when several runtimes share the branch and the config is unreadable", () => {
    const { run } = branchRevert(twoRuntimes, {
      configRuntime: Effect.succeed({ _tag: "Unresolved", reason: "fingerprint failed" }),
    });
    return Effect.gen(function* () {
      const message = failureError(yield* Effect.exit(run))?.message;
      expect(message).toContain("several runtime versions (5.1.9, 5.1.8)");
      expect(message).toContain("fingerprint failed");
    });
  });

  it.effect("--runtime-version picks that runtime without reading the config", () => {
    const read = config({ ios: "5.1.9" });
    const { run, republished } = branchRevert(twoRuntimes, {
      runtimeVersion: "5.1.8",
      configRuntime: read.effect,
    });
    return Effect.gen(function* () {
      yield* run;
      expect(republished).toMatchObject([{ sourceGroupId: "grp_918_a" }]);
      expect(read.reads).toStrictEqual([]);
    });
  });

  it.effect("a single-runtime branch never needs the config", () => {
    const read = config({ ios: "0.0.0" });
    const { run, republished } = branchRevert(
      twoRuntimes.filter((entry) => entry.runtimeVersion === "5.1.9"),
      { configRuntime: read.effect },
    );
    return Effect.gen(function* () {
      yield* run;
      expect(republished).toMatchObject([{ sourceGroupId: "grp_919_good" }]);
      expect(read.reads).toStrictEqual([]);
    });
  });

  describe("nativeVersion: runtimes differ per platform", () => {
    const branch = [
      row("grp_b", "5.1.9(12)", "ios"),
      row("grp_b", "5.1.9(34)", "android"),
      row("grp_a", "5.1.9(12)", "ios"),
      row("grp_a", "5.1.9(34)", "android"),
    ];

    it.effect("--runtime-version matching one platform republishes only that update", () => {
      const { run, republished } = branchRevert(branch, {
        runtimeVersion: "5.1.9(12)",
        configRuntime: config({}).effect,
      });
      return Effect.gen(function* () {
        yield* run;
        expect(republished).toStrictEqual([
          { sourceUpdateId: "grp_a_ios", destinationBranchId: "br_example", message: "revert" },
        ]);
      });
    });

    it.effect("by default reverts each platform on its own runtime, as one group", () => {
      const { run, republished } = branchRevert(branch, { configRuntime: config({}).effect });
      return Effect.gen(function* () {
        yield* run;
        expect(republished).toMatchObject([{ sourceGroupId: "grp_a" }]);
      });
    });
  });
});

describe(revertBranchToEmbedded, () => {
  const embeddedRevert = (
    rows: readonly Row[],
    options: {
      readonly runtimeVersion?: string;
      readonly configRuntime: Effect.Effect<ConfigRuntimeResolution>;
      readonly platform?: "ios" | "android" | "all";
      readonly rollbackToEmbedded?: RollbackToEmbedded<unknown, UpdateCommandError, never>;
    },
  ) => {
    const { api, republished } = stubApi(rows);
    const stub = embeddedStub();
    const { embedded, branchIds } = stub;
    const rollbackToEmbedded = options.rollbackToEmbedded ?? stub.rollbackToEmbedded;
    const run = revertBranchToEmbedded({
      api,
      projectId: "proj_example",
      branchId: "br_example",
      branchName: "production",
      platform: options.platform ?? "all",
      runtimeVersion: options.runtimeVersion,
      configRuntime: options.configRuntime,
      message: undefined,
      environment: "staging",
      rollbackToEmbedded,
    }).pipe(Effect.provide(makeOutputModeLayer(false)));
    return { run, republished, embedded, branchIds };
  };

  // By name, the directive would go to whatever the channel of that name serves.
  it.effect("aims the directive at the id of the reverted branch", () => {
    const { run, branchIds } = embeddedRevert([row("grp_bad", "1.0.0")], {
      configRuntime: config({}).effect,
    });
    return Effect.gen(function* () {
      yield* run;
      expect(branchIds).toStrictEqual(["br_example"]);
    });
  });

  // The reported case: the latest update is on 5.1.9 while the checkout
  // resolves 5.1.6 (APP_VERSION unset). The directive must target 5.1.9.
  it.effect("targets the reverted update's runtime, not the checkout's", () => {
    const settings = config({ ios: "5.1.6" });
    const { run, embedded, republished } = embeddedRevert(
      [row("grp_919_bad", "5.1.9"), row("grp_919_good", "5.1.9")],
      { configRuntime: settings.effect, platform: "ios" },
    );
    return Effect.gen(function* () {
      yield* run;
      expect(embedded).toStrictEqual([{ ios: "5.1.9" }]);
      expect(republished).toStrictEqual([]);
      // One runtime on the branch: the config is never consulted.
      expect(settings.reads).toStrictEqual([]);
    });
  });

  it.effect("one directive per platform, each on its own runtime", () => {
    const { run, embedded } = embeddedRevert(
      [row("grp_new", "5.1.9(12)", "ios"), row("grp_new", "5.1.9(40)", "android")],
      { configRuntime: config({}).effect },
    );
    return Effect.gen(function* () {
      yield* run;
      expect(embedded).toStrictEqual([{ ios: "5.1.9(12)", android: "5.1.9(40)" }]);
    });
  });

  it.effect(
    "refuses when the checkout disagrees with the newest group on a multi-runtime branch",
    () => {
      const { run, embedded } = embeddedRevert(twoRuntimes, {
        configRuntime: config({ ios: "5.1.8" }).effect,
      });
      return Effect.gen(function* () {
        const error = failureError(yield* Effect.exit(run));
        expect(error?.message).toContain("is for runtime version 5.1.9");
        expect(embedded).toStrictEqual([]);
      });
    },
  );

  it.effect("--runtime-version targets that runtime's latest update", () => {
    const { run, embedded } = embeddedRevert(twoRuntimes, {
      runtimeVersion: "5.1.8",
      configRuntime: config({ ios: "5.1.9" }).effect,
    });
    return Effect.gen(function* () {
      yield* run;
      expect(embedded).toStrictEqual([{ ios: "5.1.8" }]);
    });
  });

  // An earlier rollback already put a directive on the checkout's (wrong)
  // runtime. It is not the update being reverted, so it must not become the
  // anchor and aim this directive at 5.1.6 again.
  it.effect("skips rollback directives when choosing the update to revert", () => {
    const { run, embedded } = embeddedRevert(
      [
        row("grp_dir_516", "5.1.6", "ios", { isRollback: true }),
        row("grp_919_bad", "5.1.9"),
        row("grp_919_good", "5.1.9"),
      ],
      { configRuntime: config({ ios: "5.1.6" }).effect, platform: "ios" },
    );
    return Effect.gen(function* () {
      yield* run;
      expect(embedded).toStrictEqual([{ ios: "5.1.9" }]);
    });
  });

  // A re-run of the branch revert would re-plan Android and could republish
  // its previous update instead of rolling it back to embedded.
  it.effect("a partial directive publish says to finish with update rollback", () => {
    const createFailed = new UpdateCommandError({ message: "android create failed" });
    const iosThenFail = (options: {
      readonly targets: PlatformRuntimeVersions;
      readonly onCreated: (created: RevertedRef) => Effect.Effect<void>;
    }) =>
      options
        .onCreated({ platform: "ios", updateId: "dir_ios", groupId: "grp_dir_new" })
        .pipe(Effect.andThen(Effect.fail(createFailed)), Effect.as({ type: "embedded" as const }));
    const { run } = embeddedRevert(
      [
        row("grp_new", "5.1.9(12)", "ios"),
        row("grp_new", "5.1.9(40)", "android"),
        row("grp_old", "5.1.9(40)", "android"),
      ],
      { configRuntime: config({}).effect, rollbackToEmbedded: iosThenFail },
    );
    return Effect.gen(function* () {
      const error = failureError(yield* Effect.exit(run));
      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error?.message).toContain(
        'Finish android with: better-update update rollback --branch "production" --platform android --runtime-version "5.1.9(40)" --environment "staging"',
      );
      expect(error?.message).not.toContain("update revert --group");
    });
  });

  it.effect("refuses, publishing nothing, when the branch has no update to revert", () => {
    const { run, embedded } = embeddedRevert([], {
      configRuntime: config({ ios: "5.1.6" }).effect,
    });
    return Effect.gen(function* () {
      const error = failureError(yield* Effect.exit(run));
      expect(error).toBeInstanceOf(UpdateCommandError);
      expect(error?.message).toContain("nothing was published");
      expect(embedded).toStrictEqual([]);
    });
  });
});

describe(revertGroup, () => {
  const run = (rows: readonly Row[], groupId: string) => {
    const { api, republished } = stubApi(rows);
    const { embedded, rollbackToEmbedded } = embeddedStub();
    const effect = revertGroup({
      api,
      projectId: "proj_example",
      groupId,
      platform: "all",
      message: undefined,
      environment: "staging",
      rollbackToEmbedded,
    }).pipe(Effect.provide(makeOutputModeLayer(false)));
    return { effect, republished, embedded };
  };

  it.effect("rolls back to embedded only the group's platforms, at the group's runtime", () => {
    const { effect, embedded } = run([row("grp_ios_only", "5.1.9", "ios")], "grp_ios_only");
    return Effect.gen(function* () {
      yield* effect;
      expect(embedded).toStrictEqual([{ ios: "5.1.9" }]);
    });
  });

  it.effect("checks 'latest' per platform with each item's own runtime", () => {
    // items[0] (iOS) is the newest on its track; the Android item is not.
    const { effect, republished } = run(
      [
        row("grp_android_fix", "1.0.0(20)", "android"),
        row("grp_b", "1.0.0(2)", "ios"),
        row("grp_b", "1.0.0(20)", "android"),
        row("grp_a", "1.0.0(2)", "ios"),
        row("grp_a", "1.0.0(20)", "android"),
      ],
      "grp_b",
    );
    return Effect.gen(function* () {
      const message = failureError(yield* Effect.exit(effect))?.message;
      expect(message).toContain('Update group "grp_b" is not the latest update');
      expect(message).toContain('android runtime version "1.0.0(20)"');
      expect(republished).toStrictEqual([]);
    });
  });

  it.effect("republishes the previous group with the default message", () => {
    const { effect, republished } = run(
      [row("grp_b", "5.1.9"), row("grp_918", "5.1.8"), row("grp_a", "5.1.9")],
      "grp_b",
    );
    return Effect.gen(function* () {
      yield* effect;
      expect(republished).toStrictEqual([
        {
          sourceGroupId: "grp_a",
          destinationBranchId: "br_example",
          message: 'Roll back to "msg grp_a" (group: grp_a)',
        },
      ]);
    });
  });
});

describe("revert safety: never half-done without saying so", () => {
  // The bad group's iOS and Android updates; their previous updates are in
  // different groups, so the revert takes two republish calls.
  const splitPrevious = (android: Partial<Row> = {}) => [
    row("grp_bad", "1.0.0", "ios"),
    row("grp_bad", "1.0.0", "android", android),
    row("grp_ios_prev", "1.0.0", "ios"),
    row("grp_android_prev", "1.0.0", "android"),
  ];

  it.effect("refuses before any call when an update being reverted is mid-rollout", () => {
    // Otherwise iOS is republished, Android hits the server's rollout 409, and
    // a re-run would revert the iOS update it just put back.
    const { run, republished } = branchRevert(splitPrevious({ rolloutPercentage: 50 }), {
      configRuntime: config({}).effect,
    });
    return Effect.gen(function* () {
      const error = failureError(yield* Effect.exit(run));
      expect(error).toBeInstanceOf(UpdateCommandError);
      expect(error?.message).toContain("mid-rollout: grp_bad_android (android");
      expect(error?.message).toContain("at 50%");
      expect(error?.message).toContain("update rollout revert");
      expect(republished).toStrictEqual([]);
    });
  });

  it.effect("a later call failing reports what went live, and the login retry stays off", () => {
    const sessionExpired = new AuthRequiredError({ message: "session expired" });
    const { run, republished } = branchRevert(splitPrevious(), {
      configRuntime: config({}).effect,
      fail: { at: 1, failure: Effect.fail(sessionExpired) },
    });
    const logins: number[] = [];
    const login = Effect.sync(() => {
      logins.push(1);
    });
    return Effect.gen(function* () {
      const error = failureError(yield* Effect.exit(retryOnceAfterLogin(run, login)));
      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error).toMatchObject({
        failure: sessionExpired,
        data: {
          published: [{ platform: "ios", updateId: "new_grp_ios_prev_ios", groupId: "grp_new_0" }],
          remainingPlatforms: ["android"],
        },
      });
      expect(error?.message).toContain("session expired");
      expect(error?.message).toContain("ios: new_grp_ios_prev_ios");
      expect(error?.message).toContain("Do not re-run this revert as-is");
      expect(error?.message).toContain(
        'update revert --group grp_bad --platform android --environment "staging"',
      );
      expect(republished).toHaveLength(2);
      expect(logins).toStrictEqual([]);
    }).pipe(Effect.provide(makeInteractiveModeLayer(true)));
  });

  it.effect("refuses a code-signed previous update before any call", () => {
    const rows = [row("grp_bad", "1.0.0"), row("grp_prev", "1.0.0", "ios", { signature: "sig" })];
    const { run, republished } = branchRevert(rows, { configRuntime: config({}).effect });
    return Effect.gen(function* () {
      const message = failureError(yield* Effect.exit(run))?.message;
      expect(message).toContain("cannot re-sign");
      expect(message).toContain("update publish --private-key-path");
      expect(message).toContain("update promote grp_prev_ios");
      expect(republished).toStrictEqual([]);
    });
  });

  it.effect("a previous rollback directive becomes a new rollback-to-embedded", () => {
    const rows = [
      row("grp_bad", "1.0.0", "ios"),
      row("grp_bad", "1.0.0", "android"),
      row("grp_dir", "1.0.0", "ios", { isRollback: true }),
      row("grp_dir", "1.0.0", "android", { isRollback: true }),
    ];
    const { run, republished, embedded } = branchRevert(rows, {
      configRuntime: config({}).effect,
    });
    return Effect.gen(function* () {
      expect(yield* run).toStrictEqual({ type: "embedded" });
      expect(embedded).toStrictEqual([{ ios: "1.0.0", android: "1.0.0" }]);
      expect(republished).toStrictEqual([]);
    });
  });

  it.effect(
    "republishes one platform and rolls back the other when only it had a directive",
    () => {
      const rows = [
        row("grp_bad", "1.0.0", "ios"),
        row("grp_bad", "1.0.0", "android"),
        row("grp_ios_prev", "1.0.0", "ios"),
        row("grp_dir", "1.0.0", "android", { isRollback: true }),
      ];
      const { run, republished, embedded } = branchRevert(rows, {
        configRuntime: config({}).effect,
      });
      return Effect.gen(function* () {
        expect(yield* run).toMatchObject({ type: "published", rollback: { type: "embedded" } });
        expect(republished).toMatchObject([{ sourceGroupId: "grp_ios_prev" }]);
        expect(embedded).toStrictEqual([{ android: "1.0.0" }]);
      });
    },
  );
});
