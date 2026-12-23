import { it } from "@effect/vitest";
import { Effect } from "effect";

import { makeOutputModeLayer } from "../../lib/output-mode";
import { revertBranchToEmbedded, revertBranchToPublished, revertGroup } from "./revert-plan";

import type { PlatformRuntimeVersions } from "../../lib/revert-target";
import type { ApiClient } from "../../services/api-client";
import type { RevertedRef } from "./revert-execute";

// `update revert --platform ios` must leave Android's devices alone.

type Platform = "ios" | "android";

const row = (groupId: string, platform: Platform, runtimeVersion = "1.0.0") => ({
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
});

type Row = ReturnType<typeof row>;

const setup = (rows: readonly Row[]) => {
  const republished: unknown[] = [];
  const embedded: PlatformRuntimeVersions[] = [];
  const api = {
    updates: {
      list: () => Effect.succeed({ items: rows, total: rows.length, page: 1, limit: 100 }),
      getGroup: ({ params }: { readonly params: { readonly groupId: string } }) =>
        Effect.succeed({ items: rows.filter((entry) => entry.groupId === params.groupId) }),
      republish: ({ payload }: { readonly payload: Readonly<Record<string, unknown>> }) =>
        Effect.sync(() => {
          republished.push(payload);
          return {
            updates: rows.filter(
              (entry) =>
                entry.id === payload["sourceUpdateId"] ||
                entry.groupId === payload["sourceGroupId"],
            ),
          };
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
  const common = {
    api,
    projectId: "proj_example",
    message: "revert",
    environment: "production",
    rollbackToEmbedded: (options: {
      readonly targets: PlatformRuntimeVersions;
      readonly onCreated: (created: RevertedRef) => Effect.Effect<void>;
    }) =>
      Effect.gen(function* () {
        embedded.push(options.targets);
        for (const platform of ["ios", "android"] as const) {
          if (options.targets[platform] !== undefined) {
            yield* options.onCreated({ platform, updateId: `dir_${platform}`, groupId: "dir" });
          }
        }
        return { type: "embedded" as const };
      }),
  };
  const branch = {
    ...common,
    branchId: "br_example",
    branchName: "production",
    runtimeVersion: undefined,
    configRuntime: Effect.die("the config must not be needed"),
  };
  return { common, branch, republished, embedded };
};

const quiet = Effect.provide(makeOutputModeLayer(false));

const BOTH = [row("bad", "ios"), row("bad", "android"), row("good", "ios"), row("good", "android")];

describe("update revert --platform", () => {
  for (const platform of ["ios", "android"] as const) {
    it.effect(`republishes the previous ${platform} update only`, () =>
      Effect.gen(function* () {
        const { branch, common, republished, embedded } = setup(BOTH);
        yield* quiet(revertBranchToPublished({ ...branch, platform }));
        yield* quiet(revertGroup({ ...common, groupId: "bad", platform }));
        const expected = {
          sourceUpdateId: `good_${platform}`,
          destinationBranchId: "br_example",
          message: "revert",
        };
        expect(republished).toStrictEqual([expected, expected]);
        expect(embedded).toStrictEqual([]);
      }),
    );

    it.effect(`rolls ${platform} back to embedded only`, () =>
      Effect.gen(function* () {
        const { branch, common, republished, embedded } = setup(BOTH.slice(0, 2));
        yield* quiet(revertBranchToEmbedded({ ...branch, platform }));
        yield* quiet(revertGroup({ ...common, groupId: "bad", platform }));
        expect(embedded).toStrictEqual([{ [platform]: "1.0.0" }, { [platform]: "1.0.0" }]);
        expect(republished).toStrictEqual([]);
      }),
    );
  }

  it.effect("reverts the platform's own newest group behind one of the other platform", () =>
    Effect.gen(function* () {
      const { branch, republished } = setup([row("android_fix", "android"), ...BOTH]);
      yield* quiet(revertBranchToPublished({ ...branch, platform: "ios" }));
      expect(republished).toStrictEqual([
        { sourceUpdateId: "good_ios", destinationBranchId: "br_example", message: "revert" },
      ]);
    }),
  );
});

describe("update revert when the platforms cannot be reverted alike", () => {
  it.effect("refuses and publishes nothing", () =>
    Effect.gen(function* () {
      const { branch, common, republished, embedded } = setup(BOTH.slice(0, 3));
      const errors = [
        yield* quiet(revertBranchToPublished({ ...branch, platform: "all" })).pipe(Effect.flip),
        yield* quiet(revertGroup({ ...common, groupId: "bad", platform: "all" })).pipe(Effect.flip),
      ];
      for (const error of errors) {
        expect((error as Error).message).toContain("Revert them one at a time");
      }
      expect([...republished, ...embedded]).toStrictEqual([]);
    }),
  );

  it.effect("refuses a published revert with nothing before the update", () =>
    Effect.gen(function* () {
      const { branch, republished, embedded } = setup(BOTH.slice(0, 2));
      const error = yield* quiet(revertBranchToPublished({ ...branch, platform: "all" })).pipe(
        Effect.flip,
      );
      expect((error as Error).message).toContain("--type embedded");
      expect([...republished, ...embedded]).toStrictEqual([]);
    }),
  );
});
