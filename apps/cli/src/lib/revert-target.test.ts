import {
  branchHasSeveralRuntimes,
  compareWithConfig,
  describeRuntimeVersions,
  latestGroupItems,
  midRollout,
  planRevert,
  republishSources,
  revertActions,
  runtimeOverrideConflict,
  runtimeVersionsOf,
  signedSteps,
} from "./revert-target";

import type { RevertCandidate } from "./revert-target";

const update = (
  groupId: string,
  runtimeVersion: string,
  platform: RevertCandidate["platform"] = "ios",
  extra: Partial<RevertCandidate> = {},
): RevertCandidate => ({
  id: `${groupId}_${platform}`,
  groupId,
  platform,
  runtimeVersion,
  isRollback: false,
  rolloutPercentage: 100,
  signature: null,
  certificateChain: null,
  manifestBody: null,
  ...extra,
});

// Newest first: app 5.1.9 and app 5.1.8 publish to one branch in turn.
const interleaved = [
  update("grp_919_b", "5.1.9"),
  update("grp_918_b", "5.1.8"),
  update("grp_919_a", "5.1.9"),
  update("grp_918_a", "5.1.8"),
];

describe(latestGroupItems, () => {
  it("takes the newest group, or the newest group on the given runtime", () => {
    expect(latestGroupItems(interleaved, undefined).map((item) => item.groupId)).toStrictEqual([
      "grp_919_b",
    ]);
    expect(latestGroupItems(interleaved, "5.1.8").map((item) => item.groupId)).toStrictEqual([
      "grp_918_b",
    ]);
  });

  it("keeps only the items on the given runtime (nativeVersion differs per platform)", () => {
    const branch = [update("grp_b", "1.0.0(2)", "ios"), update("grp_b", "1.0.0(20)", "android")];
    expect(latestGroupItems(branch, "1.0.0(2)")).toStrictEqual([branch[0]]);
    expect(latestGroupItems(branch, undefined)).toStrictEqual(branch);
    expect(latestGroupItems(branch, "9.9.9")).toStrictEqual([]);
  });
});

describe(planRevert, () => {
  it("undoes each item with the update before it on its own runtime", () => {
    expect(planRevert(interleaved, [interleaved[0]!])).toStrictEqual({
      _tag: "Republish",
      steps: [{ latest: interleaved[0], previous: interleaved[2] }],
    });
  });

  it("tracks each platform on its own runtime", () => {
    const branch = [
      update("grp_b", "1.0.0(2)", "ios"),
      update("grp_b", "1.0.0(20)", "android"),
      update("grp_other", "1.0.0(3)", "ios"),
      update("grp_a", "1.0.0(2)", "ios"),
      update("grp_a", "1.0.0(20)", "android"),
    ];
    const plan = planRevert(branch, branch.slice(0, 2));
    expect(plan).toMatchObject({
      _tag: "Republish",
      steps: [
        { latest: { id: "grp_b_ios" }, previous: { id: "grp_a_ios" } },
        { latest: { id: "grp_b_android" }, previous: { id: "grp_a_android" } },
      ],
    });
  });

  it("reports NotLatest per platform, using each item's own runtime", () => {
    // The group's iOS item is the newest on its track, but a newer Android-only
    // group sits on the Android item's runtime.
    const branch = [
      update("grp_android_fix", "1.0.0(20)", "android"),
      update("grp_b", "1.0.0(2)", "ios"),
      update("grp_b", "1.0.0(20)", "android"),
    ];
    expect(planRevert(branch, branch.slice(1))).toMatchObject({
      _tag: "NotLatest",
      item: { id: "grp_b_android" },
      latest: { groupId: "grp_android_fix" },
    });
  });

  it("separates no-previous from mixed", () => {
    const solo = [update("grp_b", "5.2.0", "ios"), update("grp_b", "5.2.0", "android")];
    expect(planRevert(solo, solo)).toStrictEqual({ _tag: "NoPrevious", items: solo });
    const mixed = [...solo, update("grp_a", "5.2.0", "ios")];
    expect(planRevert(mixed, solo)).toStrictEqual({
      _tag: "Mixed",
      withPrevious: ["ios"],
      withoutPrevious: ["android"],
    });
    expect(planRevert(mixed, [])).toStrictEqual({ _tag: "NothingToRevert" });
  });

  // 0: a bad build ended with `update rollout revert`, then a fix on top of it.
  // A republish goes to every device, so neither may be put back.
  it.each([0, 50])("goes past an update left at %i%%", (rolloutPercentage) => {
    const latest = update("grp_c", "1.0.0");
    const pulled = update("grp_b", "1.0.0", "ios", { rolloutPercentage });
    const good = update("grp_a", "1.0.0");
    expect(planRevert([latest, pulled, good], [latest])).toStrictEqual({
      _tag: "Republish",
      steps: [{ latest, previous: good }],
    });
    expect(planRevert([latest, pulled], [latest])).toStrictEqual({
      _tag: "NoPrevious",
      items: [latest],
    });
  });

  it("never republishes a group whose other platform was pulled", () => {
    const latest = [update("grp_c", "1.0.0", "ios"), update("grp_c", "1.0.0", "android")];
    const branch = [
      ...latest,
      update("grp_b", "1.0.0", "ios", { rolloutPercentage: 0 }),
      update("grp_b", "1.0.0", "android"),
      update("grp_a", "1.0.0", "ios"),
    ];
    const plan = planRevert(branch, latest);
    expect(plan._tag === "Republish" && republishSources(branch, plan.steps)).toMatchObject({
      _tag: "Updates",
      updates: [{ id: "grp_a_ios" }, { id: "grp_b_android" }],
    });
  });
});

describe(republishSources, () => {
  const branch = [
    update("grp_b", "1.0.0(2)", "ios"),
    update("grp_b", "1.0.0(20)", "android"),
    update("grp_a", "1.0.0(2)", "ios"),
    update("grp_a", "1.0.0(20)", "android"),
  ];

  it("republishes the whole group when the plan is exactly its members", () => {
    const plan = planRevert(branch, branch.slice(0, 2));
    expect(plan._tag === "Republish" && republishSources(branch, plan.steps)).toStrictEqual({
      _tag: "Group",
      groupId: "grp_a",
    });
  });

  it("republishes single updates when the group holds a platform outside the plan", () => {
    const plan = planRevert(branch, [branch[0]!]);
    expect(plan._tag === "Republish" && republishSources(branch, plan.steps)).toStrictEqual({
      _tag: "Updates",
      updates: [branch[2]],
    });
  });
});

describe("runtime checks", () => {
  it("branchHasSeveralRuntimes looks at the platforms being reverted", () => {
    expect(branchHasSeveralRuntimes(interleaved, [interleaved[0]!])).toBe(true);
    expect(branchHasSeveralRuntimes(interleaved.slice(0, 1), [interleaved[0]!])).toBe(false);
    const android = update("grp_x", "2.0.0", "android");
    expect(branchHasSeveralRuntimes([...interleaved, android], [android])).toBe(false);
  });

  it("compareWithConfig agrees, differs, or cannot tell", () => {
    const items = [update("grp_b", "5.1.9")];
    expect(compareWithConfig(items, { ios: "5.1.9", android: "5.1.9" })).toBe("Agree");
    expect(compareWithConfig(items, { ios: "5.1.8" })).toBe("Differ");
    expect(compareWithConfig(items, { android: "5.1.9" })).toBe("Unknown");
    expect(compareWithConfig(items, undefined)).toBe("Unknown");
  });

  it("describes runtimes, collapsing equal per-platform values", () => {
    expect(describeRuntimeVersions({ ios: "5.1.9", android: "5.1.9" })).toBe("5.1.9");
    expect(
      describeRuntimeVersions(
        runtimeVersionsOf([update("g", "1.0.0(2)", "ios"), update("g", "1.0.0(20)", "android")]),
      ),
    ).toBe("ios 1.0.0(2), android 1.0.0(20)");
  });
});

describe(revertActions, () => {
  it("replaces a previous rollback directive with a new rollback-to-embedded", () => {
    const branch = [
      update("grp_b", "1.0.0", "ios"),
      update("grp_b", "1.0.0", "android"),
      update("grp_dir", "1.0.0", "ios", { isRollback: true }),
      update("grp_dir", "1.0.0", "android", { isRollback: true }),
    ];
    const plan = planRevert(branch, branch.slice(0, 2));
    expect(plan._tag).toBe("Republish");
    expect(plan._tag === "Republish" && revertActions(branch, plan.steps)).toStrictEqual([
      { _tag: "RollBackToEmbedded", targets: { ios: "1.0.0", android: "1.0.0" } },
    ]);
  });

  it("republishes the non-directive platforms and rolls back the rest", () => {
    const branch = [
      update("grp_b", "1.0.0", "ios"),
      update("grp_b", "1.0.0", "android"),
      update("grp_ios_prev", "1.0.0", "ios"),
      update("grp_dir", "1.0.0", "android", { isRollback: true }),
    ];
    const plan = planRevert(branch, branch.slice(0, 2));
    expect(plan._tag === "Republish" && revertActions(branch, plan.steps)).toStrictEqual([
      { _tag: "RepublishGroup", groupId: "grp_ios_prev" },
      { _tag: "RollBackToEmbedded", targets: { android: "1.0.0" } },
    ]);
  });

  it("republishes one update at a time when the previous updates are in different groups", () => {
    const branch = [
      update("grp_b", "1.0.0", "ios"),
      update("grp_b", "1.0.0", "android"),
      update("grp_ios_prev", "1.0.0", "ios"),
      update("grp_android_prev", "1.0.0", "android"),
    ];
    const plan = planRevert(branch, branch.slice(0, 2));
    expect(
      plan._tag === "Republish" && revertActions(branch, plan.steps).map((action) => action._tag),
    ).toStrictEqual(["RepublishUpdate", "RepublishUpdate"]);
  });
});

describe(midRollout, () => {
  it("flags only partial rollouts (0 < % < 100)", () => {
    const items = [
      update("grp_full", "1.0.0", "ios"),
      update("grp_half", "1.0.0", "android", { rolloutPercentage: 50 }),
      update("grp_zero", "2.0.0", "android", { rolloutPercentage: 0 }),
    ];
    expect(midRollout(items).map((item) => item.groupId)).toStrictEqual(["grp_half"]);
  });
});

describe(signedSteps, () => {
  const step = (previous: Partial<RevertCandidate>) => ({
    latest: update("grp_b", "1.0.0"),
    previous: update("grp_a", "1.0.0", "ios", previous),
  });

  it("flags signed or precomputed previous updates and signed directives", () => {
    expect(signedSteps([step({})])).toStrictEqual([]);
    expect(signedSteps([step({ signature: "sig=:x:" })])).toHaveLength(1);
    expect(signedSteps([step({ certificateChain: "pem" })])).toHaveLength(1);
    expect(signedSteps([step({ manifestBody: "{}" })])).toHaveLength(1);
    expect(signedSteps([step({ isRollback: true })])).toStrictEqual([]);
    expect(signedSteps([step({ isRollback: true, signature: "sig=:x:" })])).toHaveLength(1);
  });
});

describe(runtimeOverrideConflict, () => {
  it("allows one platform, or platforms that share one runtime", () => {
    expect(
      runtimeOverrideConflict([{ platform: "ios", runtimeVersion: undefined }]),
    ).toBeUndefined();
    expect(
      runtimeOverrideConflict([
        { platform: "ios", runtimeVersion: "1.0.0" },
        { platform: "android", runtimeVersion: "1.0.0" },
      ]),
    ).toBeUndefined();
  });

  it("refuses platforms on different runtimes, or unknown ones", () => {
    expect(
      runtimeOverrideConflict([
        { platform: "ios", runtimeVersion: "1.0.0(2)" },
        { platform: "android", runtimeVersion: "1.0.0(20)" },
      ]),
    ).toContain("resolve different ones (ios 1.0.0(2), android 1.0.0(20))");
    expect(
      runtimeOverrideConflict([
        { platform: "ios", runtimeVersion: "1.0.0" },
        { platform: "android", runtimeVersion: undefined },
      ]),
    ).toContain("could not confirm");
  });
});
