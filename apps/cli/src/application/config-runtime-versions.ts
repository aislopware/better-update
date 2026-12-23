import { Effect } from "effect";

import { readRuntimeVersionMeta } from "../lib/build-profile";
import { pullEnvVars } from "../lib/env-exporter";
import { readExpoConfig } from "../lib/expo-config";
import { runFingerprintForPlatform } from "../lib/fingerprint";
import { formatCause } from "../lib/format-error";
import { readProjectId } from "../lib/project-link";
import { resolveRuntimeVersion } from "../lib/runtime-version";
import { resolveUpdatePlatforms } from "../lib/update-platforms";
import { apiClient } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";

import type { Platform } from "../lib/build-profile";
import type { ExpoConfig } from "../lib/expo-config";
import type { PlatformRuntimeVersions } from "../lib/revert-target";
import type { UpdatePlatformOption } from "../lib/update-platforms";

/**
 * The runtimeVersion `update publish` stamps on a platform's update, resolved
 * from the (env-overlaid) Expo config. Per platform: the `nativeVersion` policy
 * folds in ios.buildNumber / android.versionCode, so the two platforms differ.
 */
export const resolveConfigRuntimeVersion = (params: {
  readonly config: ExpoConfig;
  readonly platform: Platform;
  readonly projectRoot: string;
  /** The variables the config was evaluated with. */
  readonly envVars: Readonly<Record<string, string>>;
}) => {
  const { platform, projectRoot, envVars } = params;
  const meta = readRuntimeVersionMeta(params.config, platform);
  return resolveRuntimeVersion({
    raw: meta.rawRuntimeVersion,
    appVersion: meta.appVersion,
    projectRoot,
    buildNumber: meta.buildNumber,
    sdkVersion: meta.sdkVersion,
    fingerprint: runFingerprintForPlatform({ projectRoot, platform, envVars }),
  });
};

export type ConfigRuntimeResolution =
  | { readonly _tag: "Resolved"; readonly runtimeVersions: PlatformRuntimeVersions }
  | { readonly _tag: "Unresolved"; readonly reason: string };

/**
 * Best-effort: the runtime version(s) the current project would publish under,
 * read the way `update rollback` reads them (server env for `environment`
 * overlaid on process.env, then the Expo config). Never fails; a project whose
 * config or runtimeVersion cannot be read comes back `Unresolved` with the
 * reason, so the caller decides whether guessing is safe.
 */
export const readConfigRuntimeVersions = (options: {
  readonly platform: UpdatePlatformOption;
  readonly environment: string;
}) =>
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    const projectRoot = yield* runtime.cwd;
    const api = yield* apiClient;
    const projectId = yield* readProjectId;
    const environmentVars = yield* pullEnvVars(api, {
      projectId,
      environment: options.environment,
    });
    const config = yield* readExpoConfig(projectRoot, environmentVars);
    const entries = yield* Effect.forEach(
      resolveUpdatePlatforms(config, options.platform),
      (platform) =>
        resolveConfigRuntimeVersion({
          config,
          platform,
          projectRoot,
          envVars: environmentVars,
        }).pipe(Effect.map((runtimeVersion) => [platform, runtimeVersion] as const)),
      { concurrency: 1 },
    );
    return entries.length === 0
      ? ({
          _tag: "Unresolved",
          reason: "the Expo config has no ios or android section",
        } satisfies ConfigRuntimeResolution)
      : ({
          _tag: "Resolved",
          runtimeVersions: Object.fromEntries(entries),
        } satisfies ConfigRuntimeResolution);
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        _tag: "Unresolved",
        reason: formatCause(error),
      } satisfies ConfigRuntimeResolution),
    ),
  );
