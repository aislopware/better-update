import path from "node:path";

import { FileSystem, Effect } from "effect";

import { findIosArtifact } from "../../lib/artifact-finder";
import { BuildFailedError, MissingCredentialsError, ProvisioningError } from "../../lib/exit-codes";
import { applyTargetSigning } from "../../lib/ios-codesign-pbxproj";
import { renderExportOptionsPlist } from "../../lib/ios-export-options";
import { acquireKeychain } from "../../lib/ios-keychain";
import { installProvisioningProfile, requireProfileCertificate } from "../../lib/ios-provisioning";
import { discoverSchemeTargets } from "../../lib/ios-scheme-targets";
import { buildSigningEntries } from "../../lib/ios-signing-entries";
import { validateIosBuild } from "../../lib/post-build-validation";
import { sha256File } from "../../lib/sha256";
import { stagedEnvironment } from "../../lib/staged-environment";
import { xcodeCompileSettings } from "../../lib/xcode-build-settings";
import { APP_CLIP_PRODUCT_TYPE } from "../../lib/xcode-targets";
import { createXcodebuildFormatter } from "../../lib/xcpretty-formatter";
import { ensurePerTargetCredentials, fetchAllCredentials } from "./ios-build-credentials";
import { runIosCustom } from "./ios-custom";
import { collectIosDebugArtifacts } from "./ios-debug-artifacts";
import { findSimulatorApp, prepareIosNative, resolveXcodeContainer } from "./ios-prepare";
import { runStep, runStepFormatted } from "./run-step";

import type { CredentialsSource } from "../../lib/build-profile";
import type { IosCredentialProfile, IosCredentials } from "../../lib/credentials-downloader";
import type { CapturedDebugArtifact } from "../../lib/debug-artifacts";
import type { DiscoveredTarget } from "../../lib/xcode-targets";
import type { RunIosBuildInput } from "./ios-build-credentials";
import type { RunStepCommand } from "./run-step";

export type { RunIosBuildInput } from "./ios-build-credentials";

const runIosSimulatorBuild = (input: RunIosBuildInput) =>
  Effect.gen(function* () {
    const { projectRoot, iosProfile, envVars, tempDir } = input;
    const commandEnv = yield* stagedEnvironment(envVars);

    const { iosDir } = yield* prepareIosNative({
      strategy: input.strategy,
      projectRoot,
      iosProfile,
      commandEnv,
      packageManager: input.packageManager,
      updateChannel: input.updateChannel,
    });

    const container = yield* resolveXcodeContainer(projectRoot, iosDir, iosProfile);
    const scheme = iosProfile.scheme ?? container.schemeBase;
    const configuration = iosProfile.buildConfiguration ?? "Release";
    const derivedDataPath = path.join(tempDir, "derived-data");

    const buildCmd: RunStepCommand = {
      command: "xcodebuild",
      args: [
        container.flag,
        container.containerPath,
        "-scheme",
        scheme,
        "-configuration",
        configuration,
        "-sdk",
        "iphonesimulator",
        "-destination",
        "generic/platform=iOS Simulator",
        "-derivedDataPath",
        derivedDataPath,
        "build",
        "CODE_SIGNING_ALLOWED=NO",
        "CODE_SIGNING_REQUIRED=NO",
        "CODE_SIGN_IDENTITY=",
        ...xcodeCompileSettings(commandEnv),
      ],
      cwd: iosDir,
      env: commandEnv,
    };

    const formatter = input.rawOutput ? undefined : createXcodebuildFormatter(projectRoot);
    yield* formatter
      ? runStepFormatted(buildCmd, "xcodebuild build (simulator)", formatter)
      : runStep(buildCmd, "xcodebuild build (simulator)");

    const productsRoot = path.join(
      derivedDataPath,
      "Build",
      "Products",
      `${configuration}-iphonesimulator`,
    );
    const appDir = yield* findSimulatorApp(productsRoot, input.bundleId);
    const archiveName = `${path.basename(appDir, ".app")}-simulator.tar.gz`;
    const archivePath = path.join(tempDir, archiveName);
    yield* runStep(
      {
        command: "tar",
        args: ["-czf", archivePath, "-C", path.dirname(appDir), path.basename(appDir)],
        cwd: projectRoot,
        env: commandEnv,
      },
      "tar simulator .app",
    );

    const { sha256, byteSize } = yield* sha256File(archivePath);
    return {
      artifactPath: archivePath,
      byteSize,
      sha256,
      debugArtifacts: [] as readonly CapturedDebugArtifact[],
    };
  });

// ── multi-target credentials + signing helpers ────────────────────

const installPerTarget = (
  signedTargets: readonly DiscoveredTarget[],
  credentials: IosCredentials,
  credentialsSource: CredentialsSource,
) =>
  Effect.gen(function* () {
    const profileByBundle = new Map(
      credentials.profiles.map((profile) => [profile.bundleIdentifier, profile]),
    );
    const missing = signedTargets.filter((target) => !profileByBundle.has(target.bundleId));
    if (missing.length > 0) {
      const list = missing
        .map((target) => `"${target.targetName}" (${target.bundleId})`)
        .join(", ");
      const hint =
        credentialsSource === "local"
          ? "Add the missing entries to credentials.json under ios.additionalProvisioningProfiles."
          : "Register the bundle identifier(s) in the dashboard and bind a provisioning profile.";
      return yield* new MissingCredentialsError({
        message: `Missing provisioning profile for signed target(s): ${list}.`,
        hint,
      });
    }

    // eslint-disable-next-line unicorn/no-array-method-this-argument -- false positive: Effect.forEach(array, callback) is not Array.prototype.forEach
    return yield* Effect.forEach(signedTargets, (target) =>
      installProfileForTarget(target, profileByBundle),
    );
  });

const installProfileForTarget = (
  target: DiscoveredTarget,
  profileByBundle: ReadonlyMap<string, IosCredentialProfile>,
) => {
  const profile = profileByBundle.get(target.bundleId);
  if (!profile) {
    // Unreachable — guarded by the caller's pre-check; keep narrowing here for the type checker.
    return Effect.fail(
      new ProvisioningError({
        message: `Internal: no profile for ${target.bundleId} after pre-check.`,
      }),
    );
  }
  return installProvisioningProfile({ profilePath: profile.profilePath }).pipe(
    Effect.map((installed) => ({ target, profile, installed })),
  );
};

const runIosDeviceBuild = (input: RunIosBuildInput) =>
  // eslint-disable-next-line eslint/max-statements -- ios device build orchestration is inherently sequential (prepare → discover targets → credentials → keychain → install profiles → mutate pbxproj → archive → exportArchive → validate → artifact)
  Effect.gen(function* () {
    const { api, tempDir, projectRoot, iosProfile, envVars } = input;
    const fs = yield* FileSystem.FileSystem;

    const { distribution } = iosProfile;
    const commandEnv = yield* stagedEnvironment(envVars);

    const { iosDir, projectPath } = yield* prepareIosNative({
      strategy: input.strategy,
      projectRoot,
      iosProfile,
      commandEnv,
      packageManager: input.packageManager,
      updateChannel: input.updateChannel,
    });

    const container = yield* resolveXcodeContainer(projectRoot, iosDir, iosProfile);
    const scheme = iosProfile.scheme ?? container.schemeBase;
    const configuration = iosProfile.buildConfiguration ?? "Release";

    const { signedTargets, mainTarget } = yield* discoverSchemeTargets({
      iosDir,
      projectPath,
      configurationName: configuration,
      scheme: { name: scheme, containerPath: container.containerPath },
      bundleId: input.bundleId,
      env: commandEnv,
    });
    if (!mainTarget) {
      return yield* new BuildFailedError({
        step: "discover signed targets",
        exitCode: 1,
        message: `No signed iOS targets found in the Xcode project for configuration "${configuration}".`,
      });
    }

    if (input.credentialsSource === "remote") {
      yield* ensurePerTargetCredentials({
        api,
        projectId: input.projectId,
        distribution: iosProfile.distribution,
        signedTargets,
        mainBundleIdentifier: mainTarget.bundleId,
        ensuredBundleIdentifier: input.bundleId,
        setupSession: input.setupSession,
        freezeCredentials: input.freezeCredentials ?? false,
      });
    }

    const credentials = yield* fetchAllCredentials({
      api,
      input,
      mainBundleIdentifier: mainTarget.bundleId,
      allBundleIdentifiers: signedTargets.map((target) => target.bundleId),
      appClipBundleIdentifiers: signedTargets.flatMap((target) =>
        target.productType === APP_CLIP_PRODUCT_TYPE ? [target.bundleId] : [],
      ),
    });

    const keychain = yield* acquireKeychain({
      tempDir,
      p12Path: credentials.p12Path,
      p12Password: credentials.p12Password,
    });

    const installedTargets = yield* installPerTarget(
      signedTargets,
      credentials,
      input.credentialsSource,
    );

    yield* requireProfileCertificate(installedTargets, keychain, {
      credentialsSource: input.credentialsSource,
      distribution,
    });

    const signingEntries = buildSigningEntries({
      installedTargets,
      signingIdentity: keychain.signingIdentity,
      nativeVersion: input.nativeVersion,
    });

    yield* applyTargetSigning({ iosDir, projectPath, entries: signingEntries });

    const archivePath = path.join(tempDir, "build.xcarchive");
    // The RN/Expo "Bundle React Native code and images" build phase honours
    // SOURCEMAP_FILE from the xcodebuild environment: it emits the sourcemap
    // of the JS bundle embedded in the binary. Non-RN projects ignore it.
    // A user-configured SOURCEMAP_FILE (e.g. a Sentry symbol-upload phase
    // reads it from the profile env) wins — capture then reads from THEIR
    // path instead of clobbering it with a CLI temp path.
    const embeddedSourcemapPath =
      commandEnv["SOURCEMAP_FILE"] ?? path.join(tempDir, "main.jsbundle.map");
    const archiveCmd: RunStepCommand = {
      command: "xcodebuild",
      args: [
        container.flag,
        container.containerPath,
        "-scheme",
        scheme,
        "-configuration",
        configuration,
        "-archivePath",
        archivePath,
        // Inside the build dir rather than Xcode's default DerivedData, whose
        // folder name hashes the (per-run) workspace path: with a stable
        // BETTER_UPDATE_BUILD_DIR every compile path repeats, so ccache hits.
        "-derivedDataPath",
        path.join(tempDir, "derived-data"),
        "archive",
        ...xcodeCompileSettings(commandEnv),
      ],
      cwd: iosDir,
      env: { ...commandEnv, SOURCEMAP_FILE: embeddedSourcemapPath },
    };

    const formatter = input.rawOutput ? undefined : createXcodebuildFormatter(projectRoot);
    yield* formatter
      ? runStepFormatted(archiveCmd, "xcodebuild archive", formatter)
      : runStep(archiveCmd, "xcodebuild archive");

    const exportOptionsPath = path.join(tempDir, "ExportOptions.plist");
    const mainInstall = installedTargets.find(
      (entry) => entry.target.targetName === mainTarget.targetName,
    );
    if (!mainInstall) {
      return yield* new BuildFailedError({
        step: "resolve main target signing",
        exitCode: 1,
        message: `Internal: main target "${mainTarget.targetName}" was not in the installed list.`,
      });
    }
    const { teamId } = mainInstall.installed;

    yield* fs.writeFileString(
      exportOptionsPath,
      renderExportOptionsPlist({
        method: distribution,
        teamId,
        provisioningProfiles: installedTargets.map(({ target, installed }) => ({
          bundleId: target.bundleId,
          profileName: installed.name,
        })),
      }),
    );

    const exportPath = path.join(tempDir, "export");
    const exportCmd: RunStepCommand = {
      command: "xcodebuild",
      args: [
        "-exportArchive",
        "-archivePath",
        archivePath,
        "-exportPath",
        exportPath,
        "-exportOptionsPlist",
        exportOptionsPath,
      ],
      cwd: iosDir,
      env: commandEnv,
    };

    yield* formatter
      ? runStepFormatted(exportCmd, "xcodebuild exportArchive", formatter)
      : runStep(exportCmd, "xcodebuild exportArchive");

    yield* validateIosBuild({
      archivePath,
      expectedTeamId: teamId,
      expectedTargets: installedTargets.map(({ target, installed }) => ({
        bundleId: target.bundleId,
        profileUuid: installed.uuid,
      })),
    });

    const artifactPath = yield* findIosArtifact({ exportPath });
    const { sha256, byteSize } = yield* sha256File(artifactPath);

    const debugArtifacts = yield* collectIosDebugArtifacts({
      archivePath,
      tempDir,
      embeddedSourcemapPath,
      commandEnv,
    });

    return { artifactPath, byteSize, sha256, debugArtifacts };
  });

export const runIosBuild = (input: RunIosBuildInput) => {
  if (input.strategy === "custom") {
    return runIosCustom(input);
  }
  return input.iosProfile.simulator === true
    ? runIosSimulatorBuild(input)
    : runIosDeviceBuild(input);
};
