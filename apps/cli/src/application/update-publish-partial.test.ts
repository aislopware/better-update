import { it } from "@effect/vitest";
import { Effect, Exit, Layer } from "effect";
import { TestConsole } from "effect/testing";

import { handleCommandErrors } from "../lib/command-errors";
import { CommandName } from "../lib/command-output";
import { BuildFailedError, UpdatePublishError } from "../lib/exit-codes";
import { makeOutputModeLayer } from "../lib/output-mode";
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

// iOS publishes, then Android's export fails — the iOS update is already live.
const iosThenAndroidFails = (platform: Platform) =>
  platform === "ios"
    ? Effect.succeed({ platform, updateId: "upd_ios_example", runtimeVersion: "1.0.0" })
    : Effect.fail(androidExportFailed);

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

describe(publishPlatformsInOrder, () => {
  it.effect("returns every platform's result when all succeed", () =>
    Effect.gen(function* () {
      const results = yield* publishPlatformsInOrder({
        platforms: ["ios", "android"],
        groupId: GROUP_ID,
        publishOne: (platform) => Effect.succeed({ platform, updateId: `upd_${platform}` }),
      });
      expect(results.map((entry) => entry.updateId)).toStrictEqual(["upd_ios", "upd_android"]);
    }),
  );

  it.effect("passes a first-platform failure through untouched (nothing is live)", () =>
    Effect.gen(function* () {
      const exit = yield* publishPlatformsInOrder({
        platforms: ["android", "ios"],
        groupId: GROUP_ID,
        publishOne: iosThenAndroidFails,
      }).pipe(Effect.exit);
      expect(failureError(exit)).toBe(androidExportFailed);
    }),
  );

  it.effect("names the live updates when a later platform fails", () =>
    Effect.gen(function* () {
      const exit = yield* publishPlatformsInOrder({
        platforms: ["ios", "android"],
        groupId: GROUP_ID,
        publishOne: iosThenAndroidFails,
      }).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      const error = failureError(exit);
      expect(error).toBeInstanceOf(UpdatePublishError);
      expect(error).toMatchObject({
        data: {
          published: [{ platform: "ios", updateId: "upd_ios_example", groupId: GROUP_ID }],
          failedPlatform: "android",
        },
      });
    }),
  );
});

describe("partial publish at the command boundary", () => {
  it.effect("--json: the error envelope carries data.published, exit 7", () => {
    const runtime = exitCodes();
    return Effect.gen(function* () {
      yield* handleCommandErrors(
        publishPlatformsInOrder({
          platforms: ["ios", "android"],
          groupId: GROUP_ID,
          publishOne: iosThenAndroidFails,
        }),
      );
      const lines = yield* TestConsole.logLines;
      expect(lines).toHaveLength(1);
      const envelope = JSON.parse(String(lines[0])) as Record<string, unknown>;
      expect(envelope).toMatchObject({
        ok: false,
        command: "update.publish",
        error: { code: 7, tag: "UpdatePublishError" },
        data: {
          published: [{ platform: "ios", updateId: "upd_ios_example", groupId: GROUP_ID }],
          failedPlatform: "android",
        },
      });
      expect(runtime.codes).toStrictEqual([7]);
    }).pipe(boundary(true, runtime));
  });

  it.effect("human mode: stderr lists what went live before the failure", () => {
    const runtime = exitCodes();
    return Effect.gen(function* () {
      yield* handleCommandErrors(
        publishPlatformsInOrder({
          platforms: ["ios", "android"],
          groupId: GROUP_ID,
          publishOne: iosThenAndroidFails,
        }),
      );
      const stderr = (yield* TestConsole.errorLines).map(String).join("\n");
      expect(stderr).toContain("Publishing android failed: expo export failed for android");
      expect(stderr).toContain(`group ${GROUP_ID} were already published and are live`);
      expect(stderr).toContain("ios: upd_ios_example");
      expect(stderr).toContain("--platform android");
      expect(yield* TestConsole.logLines).toStrictEqual([]);
    }).pipe(boundary(false, runtime));
  });
});
