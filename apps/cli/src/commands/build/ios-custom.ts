import path from "node:path";

import { Effect } from "effect";

import { findArtifactByGlob } from "../../lib/artifact-finder";
import { BuildFailedError } from "../../lib/exit-codes";
import { explicitXcodeDir, locateIosProject } from "../../lib/ios-project-dir";
import { sha256File } from "../../lib/sha256";
import { stagedEnvironment } from "../../lib/staged-environment";
import { setIosUpdateChannel } from "../../lib/update-channel-native";
import { fetchAllCredentials } from "./ios-build-credentials";
import { runStep } from "./run-step";

import type { CapturedDebugArtifact } from "../../lib/debug-artifacts";
import type { XcodeContainerPaths } from "../../lib/ios-project-dir";
import type { RunIosBuildInput } from "./ios-build-credentials";

/**
 * Best guess at the directory holding the custom build's Xcode targets.
 *
 * An explicit `workspace`/`project` in the profile is authoritative — it names
 * the container that ships, wherever it lives (`iosApp/`, a monorepo package).
 * Otherwise fall back to the custom block's `cwd`, accepting a `cwd` that is
 * already the ios dir. Guessing wrong is not fatal: `setIosUpdateChannel` warns
 * rather than failing when it finds no Expo.plist.
 *
 * Takes the values it reads rather than the whole build input: the rest
 * of `runIosCustom` needs credentials, a command executor and a real artifact
 * on disk, so this is the only part of the injection a test can pin down.
 */
export const resolveCustomIosDir = (params: {
  readonly projectRoot: string;
  /** The profile's `workspace` / `project`, relative to the project root. */
  readonly container: XcodeContainerPaths;
  /** Directory the custom command runs in. */
  readonly cwd: string;
}) => {
  if (explicitXcodeDir(params.projectRoot, params.container) !== undefined) {
    return locateIosProject(params.projectRoot, params.container).pipe(
      Effect.map(({ iosDir }) => iosDir),
    );
  }
  return Effect.succeed(
    path.basename(params.cwd) === "ios" ? params.cwd : path.join(params.cwd, "ios"),
  );
};

/** Fetch the signing credentials and name them in the variables a custom command reads. */
const customCredentialEnv = (input: RunIosBuildInput) =>
  fetchAllCredentials({
    api: input.api,
    input,
    mainBundleIdentifier: input.bundleId,
    allBundleIdentifiers: [input.bundleId],
  }).pipe(
    Effect.map((credentials) => ({
      BETTER_UPDATE_IOS_P12_PATH: credentials.p12Path,
      BETTER_UPDATE_IOS_P12_PASSWORD: credentials.p12Password,
      BETTER_UPDATE_IOS_PROVISIONING_PROFILES: credentials.profiles
        .map((profile) => profile.profilePath)
        .join(":"),
    })),
  );

/**
 * Custom-command iOS build. The resolved p12 + provisioning profiles are written
 * to `tempDir` and their paths exposed via `BETTER_UPDATE_IOS_*` env vars (unset
 * for a simulator or `withoutCredentials` profile); the
 * user's command performs the actual signing/archive. The artifact is located
 * via the profile's `artifactPath` glob.
 *
 * This path bypasses `prepareIosNative` entirely (no prebuild, no pod install),
 * so the OTA channel has to be injected here as well — otherwise a custom iOS
 * build is the one strategy left shipping an empty `EXUpdatesRequestHeaders`,
 * which is exactly the silent default-channel fallback this whole change fixes.
 */
export const runIosCustom = (input: RunIosBuildInput) =>
  Effect.gen(function* () {
    const commandEnv = yield* stagedEnvironment(input.envVars);
    const custom = input.customCommand;
    if (custom === undefined) {
      return yield* new BuildFailedError({
        step: "custom ios build",
        exitCode: 1,
        message: "Internal: custom iOS strategy selected without a custom command.",
      });
    }
    if (custom.artifactPath === undefined) {
      return yield* new BuildFailedError({
        step: "custom ios build",
        exitCode: 1,
        message: 'Custom iOS build requires "artifactPath" (e.g. "build/*.ipa") in eas.json.',
      });
    }

    const credEnv = input.skipCredentials ? {} : yield* customCredentialEnv(input);
    const cwd =
      custom.cwd === undefined ? input.projectRoot : path.join(input.projectRoot, custom.cwd);

    // Bake the OTA channel BEFORE handing control to the user's command — it
    // reads the same Expo.plist an xcodebuild archive would. A custom build may
    // have no `ios/` at all (detectPlatformGeneric permits it), so the dir is
    // derived from the profile's workspace/project when set, then the custom
    // block's `cwd`, and a `cwd` that already IS the ios dir is accepted.
    // Nothing found only warns — see `setIosUpdateChannel`.
    if (input.updateChannel !== undefined) {
      yield* setIosUpdateChannel({
        iosDir: yield* resolveCustomIosDir({
          projectRoot: input.projectRoot,
          container: input.iosProfile,
          cwd,
        }),
        channel: input.updateChannel,
      });
    }

    const buildStartMs = Date.now();

    yield* runStep(
      {
        command: "sh",
        args: ["-c", custom.command],
        cwd,
        env: { ...commandEnv, ...credEnv, ...custom.env },
      },
      "custom ios build",
    );

    const artifactPath = yield* findArtifactByGlob({
      baseDir: cwd,
      pattern: custom.artifactPath,
      minMtimeMs: buildStartMs,
    });
    const { sha256, byteSize } = yield* sha256File(artifactPath);
    return {
      artifactPath,
      byteSize,
      sha256,
      debugArtifacts: [] as readonly CapturedDebugArtifact[],
    };
  });
