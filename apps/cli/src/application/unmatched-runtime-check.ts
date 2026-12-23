import { Effect } from "effect";

import { readRuntimeVersionMeta } from "../lib/build-profile";
import { printWarn } from "../lib/warning-style";
import { apiClient } from "../services/api-client";

import type { ExpoConfig } from "../lib/expo-config";
import type { PublishedPlatformMetadata } from "./update-publish-helpers";

const unmatchedRuntimeWarning = (projectId: string, update: PublishedPlatformMetadata) =>
  Effect.gen(function* () {
    const { platform, runtimeVersion } = update;
    const api = yield* apiClient;
    const builds = { projectId, platform: [platform], limit: 1 };
    const matching = yield* api.builds.list({ query: { ...builds, runtimeVersion } });
    if (matching.items.length > 0) {
      return undefined;
    }
    const any = yield* api.builds.list({ query: builds });
    return any.items.length === 0
      ? undefined
      : `no recorded ${platform} build has runtime version ${runtimeVersion}. If the native ` +
          "code or its configuration changed, installed apps do not receive this update until " +
          "they are rebuilt. Builds recorded by an older CLI carry a hash computed without the " +
          "environment variables, so this warning is expected once after upgrading.";
  }).pipe(
    // Advisory: a robot that may publish but not read builds must see nothing.
    Effect.orElseSucceed(() => undefined),
  );

/**
 * With the `fingerprint` policy nobody chooses the runtime version, so an update
 * that no build can load would publish without a sign. Warns for each such
 * platform and returns the warnings for the JSON result; never fails.
 */
export const warnOnUnmatchedRuntimes = (params: {
  readonly projectId: string;
  readonly expoConfig: ExpoConfig;
  readonly updates: readonly PublishedPlatformMetadata[];
}) =>
  Effect.gen(function* () {
    const found = yield* Effect.forEach(
      params.updates.filter(({ platform }) => {
        const raw = readRuntimeVersionMeta(params.expoConfig, platform).rawRuntimeVersion;
        return typeof raw === "object" && raw.policy === "fingerprint";
      }),
      (update) => unmatchedRuntimeWarning(params.projectId, update),
      { concurrency: "unbounded" },
    );
    const warnings = found.filter((warning): warning is string => warning !== undefined);
    yield* Effect.forEach(warnings, printWarn, { discard: true });
    return warnings;
  });
