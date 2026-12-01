import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Exit, Layer } from "effect";

import { fromGenericProfile } from "./build-profile";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { detectPlatformGeneric } from "./platform-detect";

import type { EasBuildProfile } from "./eas-config";

const nonInteractive = Layer.mergeAll(NodeServices.layer, makeInteractiveModeLayer(false));

const detect = (
  eas: EasBuildProfile,
  dirs: { readonly hasIosDir: boolean; readonly hasAndroidDir: boolean },
) =>
  detectPlatformGeneric(undefined, { profile: fromGenericProfile(eas, "p1"), ...dirs }).pipe(
    Effect.provide(nonInteractive),
  );

const bothDirs = { hasIosDir: true, hasAndroidDir: true };

describe(detectPlatformGeneric, () => {
  it.effect("builds the one platform a profile names, though both sections resolve", () =>
    Effect.gen(function* () {
      expect(yield* detect({ android: { format: "apk" } }, bothDirs)).toBe("android");
      expect(yield* detect({ ios: { simulator: true } }, bothDirs)).toBe("ios");
    }),
  );

  it.effect("falls back to the native dirs for a profile that names no platform", () =>
    Effect.gen(function* () {
      expect(
        yield* detect({ channel: "production" }, { hasIosDir: false, hasAndroidDir: true }),
      ).toBe("android");
    }),
  );

  it.effect("asks for --platform when a platform-neutral profile meets both dirs", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(detect({ channel: "production" }, bothDirs));
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.effect("cannot infer a mobile platform from a desktop-only profile", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(detect({ macos: { artifact: "dmg" } }, bothDirs));
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
