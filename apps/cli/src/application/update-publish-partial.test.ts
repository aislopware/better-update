import { it } from "@effect/vitest";
import { Effect, Exit, Layer } from "effect";
import { TestConsole } from "effect/testing";

import { handleCommandErrors } from "../lib/command-errors";
import { CommandName } from "../lib/command-output";
import { AuthRequiredError, BuildFailedError, PartialCompletionError } from "../lib/exit-codes";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { makeOutputModeLayer } from "../lib/output-mode";
import { retryOnceAfterLogin } from "../lib/run-command";
import { failureError } from "../lib/test-utils";
import { CliRuntime } from "../services/cli-runtime";
import { publishPlatformsInOrder } from "./update-publish-partial";

import type { Platform } from "../lib/build-profile";

const GROUP_ID = "00000000-0000-4000-8000-000000000001";

const androidExportFailed = new BuildFailedError({
  step: "expo export",
  exitCode: 1,
  message: "expo export failed for android",
});

type MarkLive = (updateId: string) => Effect.Effect<void>;

// Creates the iOS row (live from then on), then finishes the platform.
const publishedIos = (platform: Platform, markLive: MarkLive) =>
  markLive("upd_ios_example").pipe(
    Effect.as({ platform, updateId: "upd_ios_example", runtimeVersion: "1.0.0" }),
  );

// iOS publishes, then Android fails — the iOS update is already live.
const iosThen =
  <Err>(androidFailure: Effect.Effect<never, Err>) =>
  (platform: Platform, markLive: MarkLive) =>
    platform === "ios" ? publishedIos(platform, markLive) : androidFailure;

const iosThenAndroidExportFails = iosThen(Effect.fail(androidExportFailed));

const exitCodes = () => {
  const codes: number[] = [];
  return {
    codes,
    layer: Layer.succeed(CliRuntime, {
      setExitCode: (code: number) =>
        Effect.sync(() => {
          codes.push(code);
        }),
    } as unknown as CliRuntime["Service"]),
  };
};

const boundary = (json: boolean, runtime: ReturnType<typeof exitCodes>) =>
  Effect.provide(
    Layer.mergeAll(
      makeOutputModeLayer(json),
      runtime.layer,
      Layer.succeed(CommandName, "update.publish"),
    ),
  );

const expectedData = {
  published: [{ platform: "ios", updateId: "upd_ios_example", groupId: GROUP_ID }],
  failedPlatform: "android",
};

describe(publishPlatformsInOrder, () => {
  it.effect("returns every platform's result when all succeed", () =>
    Effect.gen(function* () {
      const results = yield* publishPlatformsInOrder({
        platforms: ["ios", "android"],
        groupId: GROUP_ID,
        publishOne: (platform, markLive) =>
          markLive(`upd_${platform}`).pipe(Effect.as({ platform, updateId: `upd_${platform}` })),
      });
      expect(results.map((entry) => entry.updateId)).toStrictEqual(["upd_ios", "upd_android"]);
    }),
  );

  it.effect("passes a first-platform failure through untouched (nothing is live)", () =>
    Effect.gen(function* () {
      const exit = yield* publishPlatformsInOrder({
        platforms: ["android", "ios"],
        groupId: GROUP_ID,
        publishOne: iosThenAndroidExportFails,
      }).pipe(Effect.exit);
      expect(failureError(exit)).toBe(androidExportFailed);
    }),
  );

  it.effect("wraps a later failure, keeping the original error inside", () =>
    Effect.gen(function* () {
      const exit = yield* publishPlatformsInOrder({
        platforms: ["ios", "android"],
        groupId: GROUP_ID,
        publishOne: iosThenAndroidExportFails,
      }).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      const error = failureError(exit);
      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error).toMatchObject({ failure: androidExportFailed, data: expectedData });
    }),
  );

  it.effect("a defect after a live platform also reports what went live", () =>
    Effect.gen(function* () {
      const exit = yield* publishPlatformsInOrder({
        platforms: ["ios", "android"],
        groupId: GROUP_ID,
        publishOne: iosThen(Effect.die(new Error("boom"))),
      }).pipe(Effect.exit);
      const error = failureError(exit);
      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error).toMatchObject({ data: expectedData });
      expect(error!.failure).toStrictEqual(new Error("boom"));
    }),
  );

  it.effect("counts the first platform live once its row exists, even if it then crashes", () =>
    Effect.gen(function* () {
      // The iOS row is created, then a post-create phase (sourcemap/patches) dies.
      const exit = yield* publishPlatformsInOrder({
        platforms: ["ios", "android"],
        groupId: GROUP_ID,
        publishOne: (_platform, markLive) =>
          markLive("upd_ios_example").pipe(Effect.andThen(Effect.die(new Error("patch crash")))),
      }).pipe(Effect.exit);
      const error = failureError(exit);
      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error).toMatchObject({
        data: { published: expectedData.published, failedPlatform: "ios" },
      });
    }),
  );

  it.effect("prints what went live when interrupted after a platform is live", () =>
    Effect.gen(function* () {
      const exit = yield* publishPlatformsInOrder({
        platforms: ["ios", "android"],
        groupId: GROUP_ID,
        publishOne: iosThen(Effect.interrupt),
      }).pipe(Effect.exit);
      expect(Exit.hasInterrupts(exit)).toBe(true);
      const stderr = (yield* TestConsole.errorLines).map(String).join("\n");
      expect(stderr).toContain("Publish interrupted.");
      expect(stderr).toContain("ios: upd_ios_example");
    }),
  );

  it.effect("prints nothing when interrupted before anything is live", () =>
    Effect.gen(function* () {
      yield* publishPlatformsInOrder({
        platforms: ["ios"],
        groupId: GROUP_ID,
        publishOne: () => Effect.interrupt,
      }).pipe(Effect.exit);
      expect(yield* TestConsole.errorLines).toStrictEqual([]);
    }),
  );
});

describe("partial publish at the command boundary", () => {
  it.effect("--json: original tag + exit code, data.published in the envelope", () => {
    const runtime = exitCodes();
    return Effect.gen(function* () {
      yield* handleCommandErrors(
        publishPlatformsInOrder({
          platforms: ["ios", "android"],
          groupId: GROUP_ID,
          publishOne: iosThenAndroidExportFails,
        }),
      );
      const lines = yield* TestConsole.logLines;
      expect(lines).toHaveLength(1);
      expect(JSON.parse(String(lines[0]))).toMatchObject({
        ok: false,
        command: "update.publish",
        error: { code: 6, tag: "BuildFailedError", message: "expo export failed for android" },
        data: expectedData,
      });
      expect(runtime.codes).toStrictEqual([6]);
    }).pipe(boundary(true, runtime));
  });

  it.effect("--json: a defect exits 1 and still carries data.published", () => {
    const runtime = exitCodes();
    return Effect.gen(function* () {
      yield* handleCommandErrors(
        publishPlatformsInOrder({
          platforms: ["ios", "android"],
          groupId: GROUP_ID,
          publishOne: iosThen(Effect.die(new Error("boom"))),
        }),
      );
      const lines = yield* TestConsole.logLines;
      expect(JSON.parse(String(lines[0]))).toMatchObject({
        error: { code: 1, tag: "Unknown", message: "boom" },
        data: expectedData,
      });
      expect(runtime.codes).toStrictEqual([1]);
    }).pipe(boundary(true, runtime));
  });

  it.effect("human mode: the original message, then what went live", () => {
    const runtime = exitCodes();
    return Effect.gen(function* () {
      yield* handleCommandErrors(
        publishPlatformsInOrder({
          platforms: ["ios", "android"],
          groupId: GROUP_ID,
          publishOne: iosThenAndroidExportFails,
        }),
      );
      const stderr = (yield* TestConsole.errorLines).map(String).join("\n");
      expect(stderr.split("\n")[0]).toBe("expo export failed for android");
      expect(stderr).toContain(`group ${GROUP_ID} were already published (they are live)`);
      expect(stderr).toContain("ios: upd_ios_example");
      expect(stderr).toContain("Publishing android failed.");
      expect(yield* TestConsole.logLines).toStrictEqual([]);
      expect(runtime.codes).toStrictEqual([6]);
    }).pipe(boundary(false, runtime));
  });
});

describe("auto-login retry vs partial publish", () => {
  const countingRun = (androidFailure: Effect.Effect<never, AuthRequiredError>) => {
    const calls: Platform[] = [];
    const logins: number[] = [];
    const publish = publishPlatformsInOrder({
      platforms: ["ios", "android"],
      groupId: GROUP_ID,
      publishOne: (platform, markLive) =>
        Effect.suspend(() => {
          calls.push(platform);
          return iosThen(androidFailure)(platform, markLive);
        }),
    });
    const login = Effect.sync(() => {
      logins.push(1);
    });
    return { calls, logins, run: retryOnceAfterLogin(publish, login) };
  };

  it.effect("never logs in and re-runs once a platform is live", () => {
    const { calls, logins, run } = countingRun(
      Effect.fail(new AuthRequiredError({ message: "session expired" })),
    );
    return Effect.gen(function* () {
      const exit = yield* run.pipe(Effect.exit);
      expect(failureError(exit)).toBeInstanceOf(PartialCompletionError);
      expect(logins).toStrictEqual([]);
      expect(calls).toStrictEqual(["ios", "android"]);
    }).pipe(Effect.provide(makeInteractiveModeLayer(true)));
  });

  it.effect("still logs in and retries when nothing is live yet", () => {
    const calls: number[] = [];
    const logins: number[] = [];
    const firstPlatformAuthFails = publishPlatformsInOrder({
      platforms: ["ios"],
      groupId: GROUP_ID,
      publishOne: (platform, markLive) =>
        Effect.suspend(() => {
          calls.push(calls.length);
          return calls.length === 1
            ? Effect.fail(new AuthRequiredError({ message: "session expired" }))
            : publishedIos(platform, markLive);
        }),
    });
    return Effect.gen(function* () {
      const results = yield* retryOnceAfterLogin(
        firstPlatformAuthFails,
        Effect.sync(() => {
          logins.push(1);
        }),
      );
      expect(results).toHaveLength(1);
      expect(logins).toStrictEqual([1]);
      expect(calls).toHaveLength(2);
    }).pipe(Effect.provide(makeInteractiveModeLayer(true)));
  });
});
