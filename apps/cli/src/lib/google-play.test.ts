import { it } from "@effect/vitest";
import { Effect } from "effect";

import { buildTrackRelease, uploadBundle } from "./google-play";

describe(uploadBundle, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.effect("sends the bundle without copying it", () =>
    Effect.gen(function* () {
      const bodies: unknown[] = [];
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        bodies.push(init.body);
        return Response.json({ versionCode: 42 });
      });
      const aabBytes = new Uint8Array([1, 2, 3]);
      const { versionCode } = yield* uploadBundle({
        accessToken: "example",
        packageName: "com.example.app",
        editId: "edit-1",
        aabBytes,
      });
      expect(versionCode).toBe(42);
      const [body] = bodies;
      expect(body instanceof Uint8Array && body.buffer).toBe(aabBytes.buffer);
    }),
  );
});

describe(buildTrackRelease, () => {
  it("includes userFraction only for a staged (inProgress) rollout", () => {
    const release = buildTrackRelease({
      releaseStatus: "inProgress",
      versionCode: 42,
      rollout: 0.1,
    });
    expect(release.status).toBe("inProgress");
    expect(release.versionCodes).toStrictEqual(["42"]);
    expect(release.userFraction).toBe(0.1);
  });

  it("drops userFraction for completed releases even when a rollout is given", () => {
    const release = buildTrackRelease({
      releaseStatus: "completed",
      versionCode: 7,
      rollout: 0.25,
    });
    expect(release.userFraction).toBeUndefined();
  });

  it("drops userFraction for draft and halted releases", () => {
    expect(
      buildTrackRelease({ releaseStatus: "draft", versionCode: 1, rollout: 0.5 }).userFraction,
    ).toBeUndefined();
    expect(
      buildTrackRelease({ releaseStatus: "halted", versionCode: 1, rollout: 0.5 }).userFraction,
    ).toBeUndefined();
  });

  it("omits userFraction when no rollout is provided", () => {
    const release = buildTrackRelease({
      releaseStatus: "inProgress",
      versionCode: 9,
      rollout: null,
    });
    expect(release.userFraction).toBeUndefined();
  });

  it("attaches en-US release notes when provided", () => {
    const release = buildTrackRelease({
      releaseStatus: "completed",
      versionCode: 3,
      rollout: null,
      releaseNotes: "Bug fixes",
    });
    expect(release.releaseNotes).toStrictEqual([{ language: "en-US", text: "Bug fixes" }]);
  });

  it("omits release notes when none are provided", () => {
    const release = buildTrackRelease({
      releaseStatus: "completed",
      versionCode: 3,
      rollout: null,
    });
    expect(release.releaseNotes).toBeUndefined();
  });
});
