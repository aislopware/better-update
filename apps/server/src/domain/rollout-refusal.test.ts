import { rolloutRefusal } from "./rollout-refusal";

const update = { id: "update-1", platform: "ios", isEmbedded: false };

describe(rolloutRefusal, () => {
  it("names the live update and what to do about it", () => {
    const message = rolloutRefusal({ update, newerLiveId: "update-2", newerId: "update-3" });
    expect(message).toContain("Update update-1 (ios)");
    expect(message).toContain("update-2 is live");
    expect(message).toContain("Revert update-2 first, pause the channel, or publish a rollback");
  });

  it("offers 0% and 100% when everything newer was reverted", () => {
    const message = rolloutRefusal({ update, newerLiveId: null, newerId: "update-3" });
    expect(message).toContain("update-3 is newer and was reverted to 0%");
    expect(message).toContain("Only 0% or 100% is possible here");
  });

  it("says that an embedded baseline has no rollout", () => {
    const message = rolloutRefusal({
      update: { ...update, isEmbedded: true },
      newerLiveId: "update-2",
      newerId: "update-2",
    });
    expect(message).toBe("Update update-1 (ios) is an embedded baseline, which has no rollout.");
  });
});
