import { it } from "@effect/vitest";
import { Effect } from "effect";

import { makeOutputModeLayer } from "../../lib/output-mode";
import { failureError } from "../../lib/test-utils";
import { UpdateCommandError } from "./helpers";
import { revertBranchToPublished, revertGroup } from "./revert-plan";

import type { ConfigRuntimeResolution } from "../../application/config-runtime-versions";
import type { PlatformRuntimeVersions } from "../../lib/revert-target";
import type { ApiClient } from "../../services/api-client";

interface Row {
  readonly id: string;
  readonly groupId: string;
  readonly platform: "ios" | "android";
  readonly runtimeVersion: string;
  readonly branchId: string;
  readonly message: string;
}

const row = (groupId: string, runtimeVersion: string, platform: Row["platform"] = "ios"): Row => ({
  id: `${groupId}_${platform}`,
  groupId,
  platform,
  runtimeVersion,
  branchId: "br_example",
  message: `msg ${groupId}`,
});

/** Stub API: `rows` are the branch's updates, newest first; records republish payloads. */
const stubApi = (rows: readonly Row[]) => {
  const republished: Record<string, unknown>[] = [];
  const api = {
    updates: {
      list: () => Effect.succeed({ items: rows, total: rows.length, page: 1, limit: 100 }),
      getGroup: ({ params }: { readonly params: { readonly groupId: string } }) =>
        Effect.succeed({ items: rows.filter((entry) => entry.groupId === params.groupId) }),
      republish: ({ payload }: { readonly payload: Record<string, unknown> }) => {
        republished.push(payload);
        return Effect.succeed({ updates: [] });
      },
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
  },
) => {
  const { api, republished } = stubApi(rows);
  const run = revertBranchToPublished({
    api,
    projectId: "proj_example",
    branchId: "br_example",
    branchName: "production",
    platform: options.platform ?? "all",
    runtimeVersion: options.runtimeVersion,
    configRuntime: options.configRuntime,
    message: "revert",
  }).pipe(Effect.provide(makeOutputModeLayer(false)));
  return { run, republished };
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

describe(revertGroup, () => {
  const run = (rows: readonly Row[], groupId: string) => {
    const { api, republished } = stubApi(rows);
    const embedded: PlatformRuntimeVersions[] = [];
    const effect = revertGroup({
      api,
      projectId: "proj_example",
      groupId,
      platform: "all",
      message: undefined,
      rollbackToEmbedded: ({ targets }) =>
        Effect.sync(() => {
          embedded.push(targets);
          return { type: "embedded" as const };
        }),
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
