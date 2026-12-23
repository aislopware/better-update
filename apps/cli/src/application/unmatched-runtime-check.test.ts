import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { makeOutputModeLayer } from "../lib/output-mode";
import { ApiClientService } from "../services/api-client";
import { warnOnUnmatchedRuntimes } from "./unmatched-runtime-check";

import type { ExpoConfig } from "../lib/expo-config";

interface BuildQuery {
  readonly platform: readonly string[];
  readonly runtimeVersion?: string;
}

const run = (
  runtimeVersion: NonNullable<ExpoConfig["runtimeVersion"]>,
  list: (query: BuildQuery) => Effect.Effect<{ readonly items: readonly unknown[] }, Error>,
) =>
  warnOnUnmatchedRuntimes({
    projectId: "proj_example",
    expoConfig: { runtimeVersion },
    updates: [
      { platform: "ios", updateId: "u1", runtimeVersion: "hash-ios" },
      { platform: "android", updateId: "u2", runtimeVersion: "hash-android" },
    ],
  }).pipe(
    Effect.provide(
      Layer.merge(
        makeOutputModeLayer(true),
        Layer.succeed(ApiClientService, {
          get: Effect.succeed({
            builds: { list: ({ query }: { readonly query: BuildQuery }) => list(query) },
          }),
        } as unknown as typeof ApiClientService.Service),
      ),
    ),
  );

const FINGERPRINT = { policy: "fingerprint" };

describe(warnOnUnmatchedRuntimes, () => {
  it.effect("warns for the platform whose builds all have another runtime version", () =>
    Effect.gen(function* () {
      const warnings = yield* run(FINGERPRINT, ({ platform, runtimeVersion }) =>
        Effect.succeed({
          items: runtimeVersion === undefined || platform.includes("android") ? [{}] : [],
        }),
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("no recorded ios build has runtime version hash-ios");
      expect(warnings[0]).toContain("expected once after upgrading");
    }),
  );

  it.effect("says nothing for a project that records no builds", () =>
    Effect.gen(function* () {
      expect(yield* run(FINGERPRINT, () => Effect.succeed({ items: [] }))).toStrictEqual([]);
    }),
  );

  it.effect("says nothing when the builds cannot be read", () =>
    Effect.gen(function* () {
      expect(yield* run(FINGERPRINT, () => Effect.fail(new Error("Forbidden")))).toStrictEqual([]);
    }),
  );

  it.effect("asks nothing for a runtime version the project chose itself", () =>
    Effect.gen(function* () {
      const warnings = yield* run("1.0.0", () => Effect.die(new Error("no request expected")));
      expect(warnings).toStrictEqual([]);
    }),
  );
});
