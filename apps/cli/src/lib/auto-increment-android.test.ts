import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { applyAutoIncrement } from "./auto-increment";
import { makeOutputModeLayer } from "./output-mode";

import type { ApplyAutoIncrementInput } from "./auto-increment";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bu-auto-increment-"));
  writeFileSync(path.join(dir, "package.json"), "{}");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const expo = {
  name: "Example",
  slug: "example",
  version: "1.2.3",
  ios: { bundleIdentifier: "com.example.app", buildNumber: "7" },
  android: { package: "com.example.app", versionCode: 41 },
};

/** app.json after the bump. */
const bump = (modes: Pick<ApplyAutoIncrementInput, "platform" | "iosMode" | "androidMode">) =>
  Effect.gen(function* () {
    const appJson = path.join(dir, "app.json");
    writeFileSync(appJson, JSON.stringify({ expo }));
    yield* applyAutoIncrement({ projectRoot: dir, config: expo, ...modes });
    return JSON.parse(readFileSync(appJson, "utf8")).expo;
  }).pipe(Effect.provide(makeOutputModeLayer(true)));

describe("applyAutoIncrement, per platform and mode", () => {
  it.effect("bumps the version code alone, and keeps the rest of the config", () =>
    Effect.gen(function* () {
      expect(yield* bump({ platform: "android", androidMode: "versionCode" })).toStrictEqual({
        ...expo,
        android: { ...expo.android, versionCode: 42 },
      });
    }),
  );

  it.effect("bumps the version together with the build number of the platform built", () =>
    Effect.gen(function* () {
      expect(yield* bump({ platform: "android", androidMode: "version" })).toStrictEqual({
        ...expo,
        version: "1.2.4",
        android: { ...expo.android, versionCode: 42 },
      });
      expect(yield* bump({ platform: "ios", iosMode: "version" })).toStrictEqual({
        ...expo,
        version: "1.2.4",
        ios: { ...expo.ios, buildNumber: "8" },
      });
    }),
  );

  it.effect("changes nothing for a platform without a mode", () =>
    Effect.gen(function* () {
      expect(yield* bump({ platform: "android", iosMode: "buildNumber" })).toStrictEqual(expo);
      expect(yield* bump({ platform: "ios", androidMode: "versionCode" })).toStrictEqual(expo);
    }),
  );
});
