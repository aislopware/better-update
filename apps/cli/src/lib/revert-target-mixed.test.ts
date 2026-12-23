import { compareWithConfig, republishSources, revertActions } from "./revert-target";

import type { RevertCandidate } from "./revert-target";

const update = (
  groupId: string,
  platform: RevertCandidate["platform"],
  extra: Partial<RevertCandidate> = {},
): RevertCandidate => ({
  id: `${groupId}_${platform}`,
  groupId,
  platform,
  runtimeVersion: "1.0.0",
  isRollback: false,
  rolloutPercentage: 100,
  signature: null,
  certificateChain: null,
  manifestBody: null,
  ...extra,
});

describe("a revert whose platforms differ", () => {
  it("the config must agree on every platform, not on one", () => {
    const items = [update("g", "ios"), update("g", "android")];
    expect(compareWithConfig(items, { ios: "1.0.0", android: "2.0.0" })).toBe("Differ");
    expect(compareWithConfig(items, { ios: "2.0.0", android: "1.0.0" })).toBe("Differ");
  });

  it("previous updates of two groups are republished one by one, never as one group", () => {
    const ios = update("older", "ios");
    const android = update("newer", "android");
    const branch = [
      update("bad", "ios"),
      update("bad", "android"),
      android,
      update("newer", "ios", { rolloutPercentage: 0 }),
      ios,
    ];
    const steps = [
      { latest: branch[0]!, previous: ios },
      { latest: branch[1]!, previous: android },
    ];
    expect(republishSources(branch, steps)).toStrictEqual({
      _tag: "Updates",
      updates: [ios, android],
    });
    expect(revertActions(branch, steps)).toStrictEqual([
      { _tag: "RepublishUpdate", update: ios },
      { _tag: "RepublishUpdate", update: android },
    ]);
  });

  it("a group with a member outside the plan is not republished whole", () => {
    // Two runtimes of one platform in the same group: as many members as steps.
    const planned = [update("g", "ios"), update("h", "android")];
    const branch = [...planned, update("g", "ios", { id: "g_ios_2", runtimeVersion: "2.0.0" })];
    expect(
      republishSources(
        branch,
        planned.map((previous) => ({ latest: previous, previous })),
      ),
    ).toMatchObject({ _tag: "Updates" });
  });

  it("only directives to undo means no republish at all", () => {
    const latest = update("bad", "ios");
    const previous = update("directive", "ios", { isRollback: true });
    expect(revertActions([latest, previous], [{ latest, previous }])).toStrictEqual([
      { _tag: "RollBackToEmbedded", targets: { ios: "1.0.0" } },
    ]);
    expect(revertActions([latest], [])).toStrictEqual([]);
  });
});
