import { describeRevertRuntime, selectRevertTarget } from "./revert-target";

import type { RevertCandidate } from "./revert-target";

const update = (
  groupId: string,
  runtimeVersion: string,
  platform: RevertCandidate["platform"] = "ios",
): RevertCandidate => ({ groupId, platform, runtimeVersion });

// Newest first, two app versions publishing to one branch in turn.
const interleaved = [
  update("grp_919_b", "5.1.9"),
  update("grp_918_b", "5.1.8"),
  update("grp_919_a", "5.1.9"),
  update("grp_918_a", "5.1.8"),
];

describe(selectRevertTarget, () => {
  it("picks the previous group on the reverted runtime, skipping the other runtime's groups", () => {
    expect(selectRevertTarget(interleaved, { ios: "5.1.9" })).toStrictEqual({
      _tag: "Found",
      latest: update("grp_919_b", "5.1.9"),
      previous: update("grp_919_a", "5.1.9"),
    });
    expect(selectRevertTarget(interleaved, { ios: "5.1.8" })).toMatchObject({
      _tag: "Found",
      latest: { groupId: "grp_918_b" },
      previous: { groupId: "grp_918_a" },
    });
  });

  it("reports NoPrevious when the runtime has a single group, even if others have more", () => {
    const branch = [update("grp_919_a", "5.1.9"), ...interleaved.slice(1)];
    expect(selectRevertTarget(branch, { ios: "5.2.0" })).toStrictEqual({ _tag: "NoPrevious" });
    expect(
      selectRevertTarget([update("grp_new", "5.2.0"), ...interleaved], { ios: "5.2.0" }),
    ).toStrictEqual({ _tag: "NoPrevious" });
  });

  it("refuses to guess when the runtime is unknown and the branch carries several", () => {
    expect(selectRevertTarget(interleaved, undefined)).toStrictEqual({
      _tag: "AmbiguousRuntime",
      runtimeVersions: ["5.1.9", "5.1.8"],
    });
  });

  it("falls back to the second-newest group when the branch carries one runtime", () => {
    const single = [update("grp_b", "5.1.9"), update("grp_b", "5.1.9", "android")];
    expect(selectRevertTarget([...single, update("grp_a", "5.1.9")], undefined)).toMatchObject({
      _tag: "Found",
      previous: { groupId: "grp_a" },
    });
  });

  it("matches each platform against its own runtime (nativeVersion policy)", () => {
    const branch = [
      update("grp_b", "1.0.0(2)", "ios"),
      update("grp_b", "1.0.0(20)", "android"),
      update("grp_other", "1.0.0(3)", "ios"),
      update("grp_a", "1.0.0(20)", "android"),
    ];
    expect(selectRevertTarget(branch, { ios: "1.0.0(2)", android: "1.0.0(20)" })).toMatchObject({
      _tag: "Found",
      latest: { groupId: "grp_b" },
      previous: { groupId: "grp_a" },
    });
  });
});

describe(describeRevertRuntime, () => {
  it("collapses identical per-platform values and spells out differing ones", () => {
    expect(describeRevertRuntime({ ios: "5.1.9", android: "5.1.9" })).toBe("5.1.9");
    expect(describeRevertRuntime({ ios: "1.0.0(2)", android: "1.0.0(20)" })).toBe(
      "ios 1.0.0(2), android 1.0.0(20)",
    );
  });
});
