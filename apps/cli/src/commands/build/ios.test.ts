import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { resolveCustomIosDir } from "./ios-custom";

import type { XcodeContainerPaths } from "../../lib/ios-project-dir";

const resolve = (container: XcodeContainerPaths, cwd: string) =>
  resolveCustomIosDir({ projectRoot: "/w/app", container, cwd }).pipe(
    Effect.provide(NodeFileSystem.layer),
  );

// A custom iOS build bypasses `prepareIosNative`, so this is what decides
// whether the OTA channel lands in the Expo.plist that ships. Getting it wrong
// is silent — the binary just falls back to the server's default channel.
describe(resolveCustomIosDir, () => {
  it.effect("derives the ios dir from an explicit workspace, wherever it lives", () =>
    Effect.gen(function* () {
      expect(yield* resolve({ workspace: "iosApp/MyApp.xcworkspace" }, "/w/app")).toBe(
        "/w/app/iosApp",
      );
    }),
  );

  it.effect("falls back to <cwd>/ios when the profile names no container", () =>
    Effect.gen(function* () {
      expect(yield* resolve({}, "/w/app/packages/m")).toBe("/w/app/packages/m/ios");
    }),
  );

  // A custom block whose `cwd` is already `ios/` must not get `ios/ios`.
  it.effect("accepts a cwd that is already the ios dir", () =>
    Effect.gen(function* () {
      expect(yield* resolve({}, "/w/app/ios")).toBe("/w/app/ios");
    }),
  );
});
