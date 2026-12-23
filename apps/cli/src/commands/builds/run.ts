import path from "node:path";

import { FileSystem, Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import type { ArtifactFormat as ArtifactFormatSchema } from "@better-update/api";

import { InvalidArgumentError, UploadFailedError } from "../../lib/exit-codes";
import { downloadToFile } from "../../lib/fetch-bytes";
import {
  bootSimulator,
  extractAppFromDmg,
  extractMacosZip,
  extractTarGz,
  extractZip,
  findAppBundle,
  installAndLaunchAndroid,
  installAndLaunchIosDevice,
  installAndLaunchIosSimulator,
  NativeRunError,
  openOnMac,
  pickAndroidDevice,
  pickSimulator,
  readApkPackageName,
  readBundleIdFromApp,
} from "../../lib/native-runner";
import { printHuman, printHumanKeyValue } from "../../lib/output";
import { optionalArgument, optionalFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { acquireBuildTempDir } from "../../lib/temp-dir";
import { apiClient } from "../../services/api-client";

import type { ApiClient } from "../../services/api-client";

type ArtifactFormat = typeof ArtifactFormatSchema.Type;
type BuildPlatform = "ios" | "android" | "macos";

const resolveBuild = (params: {
  readonly api: ApiClient;
  readonly id: string | undefined;
  readonly latest: boolean;
  readonly platform: BuildPlatform | undefined;
}) =>
  Effect.gen(function* () {
    if (params.id !== undefined) {
      return yield* params.api.builds.get({ params: { id: params.id } });
    }
    if (!params.latest) {
      return yield* new InvalidArgumentError({
        message: "Pass a build id, or use --latest --platform <ios|android|macos>.",
      });
    }
    if (!params.platform) {
      return yield* new InvalidArgumentError({
        message: "--latest requires --platform <ios|android|macos>.",
      });
    }
    const projectId = yield* readProjectId;
    const list = yield* params.api.builds.list({
      query: { projectId, platform: [params.platform], limit: 1 },
    });
    const [first] = list.items;
    if (!first) {
      return yield* new InvalidArgumentError({
        message: `No builds found for platform ${params.platform}.`,
      });
    }
    return yield* params.api.builds.get({ params: { id: first.id } });
  });

/**
 * The device an iOS build goes to, or `undefined` for a simulator. Decided
 * before the download, so a wrong flag does not cost one.
 */
const resolveIosDevice = (params: {
  readonly format: ArtifactFormat;
  readonly useDevice: boolean;
  readonly deviceId: string | undefined;
}): Effect.Effect<string | undefined, InvalidArgumentError> => {
  if (!params.useDevice && params.deviceId === undefined) {
    return Effect.undefined;
  }
  if (params.format === "tar.gz") {
    return Effect.fail(
      new InvalidArgumentError({
        message:
          "This is a simulator build, which cannot be installed on a device. Drop --device / --device-id, or run an .ipa build.",
      }),
    );
  }
  return params.deviceId === undefined
    ? Effect.fail(
        new InvalidArgumentError({
          message:
            "Pass --device-id <udid>. Run `xcrun devicectl list devices` to list connected devices.",
        }),
      )
    : Effect.succeed(params.deviceId);
};

interface IosRunParams {
  readonly tempDir: string;
  readonly artifactPath: string;
  readonly format: ArtifactFormat;
  readonly simulatorSelector: string | undefined;
  /** The device to install on; a simulator when undefined. */
  readonly deviceUdid: string | undefined;
}

const extractIosArtifact = (params: {
  readonly tempDir: string;
  readonly artifactPath: string;
  readonly format: ArtifactFormat;
  readonly subdir: string;
}) =>
  Effect.gen(function* () {
    const extractDir = path.join(params.tempDir, params.subdir);
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(extractDir, { recursive: true });
    yield* params.format === "tar.gz"
      ? extractTarGz(params.artifactPath, extractDir)
      : extractZip(params.artifactPath, extractDir);
    return extractDir;
  });

const runIosSimulator = (params: IosRunParams) =>
  Effect.gen(function* () {
    const extractDir = yield* extractIosArtifact({
      tempDir: params.tempDir,
      artifactPath: params.artifactPath,
      format: params.format,
      subdir: "ios-simulator",
    });
    const appDir = yield* findAppBundle(extractDir);
    const bundleId = yield* readBundleIdFromApp(appDir);
    const simulator = yield* pickSimulator(params.simulatorSelector);
    if (!simulator.booted) {
      yield* printHuman(`Booting simulator "${simulator.name}"...`);
      yield* bootSimulator(simulator.udid);
    }
    yield* printHuman(`Installing on simulator "${simulator.name}" (${simulator.udid})...`);
    yield* installAndLaunchIosSimulator({ udid: simulator.udid, appDir, bundleId });
    yield* printHumanKeyValue([
      ["Simulator", simulator.name],
      ["Bundle ID", bundleId],
      ["App", appDir],
    ]);
  });

const runIosDevice = (params: IosRunParams, deviceUdid: string) =>
  Effect.gen(function* () {
    const extractDir = yield* extractIosArtifact({
      tempDir: params.tempDir,
      artifactPath: params.artifactPath,
      format: params.format,
      subdir: "ios-device",
    });
    const appDir = yield* findAppBundle(extractDir);
    const bundleId = yield* readBundleIdFromApp(appDir);
    yield* printHuman(`Installing IPA on device ${deviceUdid}...`);
    yield* installAndLaunchIosDevice({
      udid: deviceUdid,
      ipaPath: params.artifactPath,
      bundleId,
    });
    yield* printHumanKeyValue([
      ["Device", deviceUdid],
      ["Bundle ID", bundleId],
      ["IPA", params.artifactPath],
    ]);
  });

const runIos = (params: IosRunParams) => {
  if (params.format === "tar.gz") {
    return runIosSimulator(params);
  }
  if (params.format === "ipa") {
    return params.deviceUdid === undefined
      ? runIosSimulator(params)
      : runIosDevice(params, params.deviceUdid);
  }
  return Effect.fail(
    new NativeRunError({
      message: `Cannot install ${params.format} on iOS; only tar.gz (simulator) or ipa are supported.`,
    }),
  );
};

interface AndroidRunParams {
  readonly artifactPath: string;
  readonly format: ArtifactFormat;
  readonly emulatorSelector: string | undefined;
  readonly packageOverride: string | undefined;
}

const runAndroid = (params: AndroidRunParams) =>
  Effect.gen(function* () {
    if (params.format === "aab") {
      return yield* new InvalidArgumentError({
        message:
          "This App Bundle build has no universal APK attached, and an .aab cannot be installed directly. Rebuild with the current CLI (the APK is attached automatically), or convert locally: bundletool build-apks --mode=universal.",
      });
    }
    if (params.format !== "apk") {
      return yield* new NativeRunError({
        message: `Cannot install ${params.format} on Android; only apk is supported.`,
      });
    }
    const device = yield* pickAndroidDevice(params.emulatorSelector);
    const detected = yield* readApkPackageName(params.artifactPath);
    const packageName = params.packageOverride ?? detected;
    if (!packageName) {
      return yield* new InvalidArgumentError({
        message:
          "Could not detect APK package name (aapt/aapt2 not on PATH). Pass --package <name> explicitly.",
      });
    }
    yield* printHuman(`Installing on Android device ${device.serial}...`);
    yield* installAndLaunchAndroid({
      serial: device.serial,
      apkPath: params.artifactPath,
      packageName,
    });
    yield* printHumanKeyValue([
      ["Device", device.serial],
      ["Package", packageName],
      ["APK", params.artifactPath],
    ]);
  });

const MACOS_RUN_FORMATS: ReadonlySet<ArtifactFormat> = new Set(["dmg", "zip", "tar.gz", "pkg"]);

interface MacosRunParams {
  readonly tempDir: string;
  readonly artifactPath: string;
  readonly format: ArtifactFormat;
}

/** Put what will be opened, a `.pkg` or the unpacked `.app`, into `destDir`. */
const placeMacosTarget = (params: MacosRunParams, destDir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (params.format === "pkg") {
      const pkgPath = path.join(destDir, path.basename(params.artifactPath));
      yield* fs.rename(params.artifactPath, pkgPath);
      return pkgPath;
    }
    if (params.format === "dmg") {
      const mountPoint = path.join(params.tempDir, "mount");
      yield* fs.makeDirectory(mountPoint, { recursive: true });
      return yield* extractAppFromDmg({ dmgPath: params.artifactPath, mountPoint, destDir });
    }
    yield* params.format === "zip"
      ? extractMacosZip(params.artifactPath, destDir)
      : extractTarGz(params.artifactPath, destDir);
    return yield* findAppBundle(destDir);
  });

/**
 * Unpack the signed container and open the app; a `.pkg` goes to Installer.
 * `open` returns while the target is still in use, so it lives in a directory
 * of its own that is kept: the system clears old temporary files itself.
 */
const runMacos = (params: MacosRunParams) =>
  Effect.gen(function* () {
    if (!MACOS_RUN_FORMATS.has(params.format)) {
      return yield* new NativeRunError({
        message: `Cannot run ${params.format} on macOS; only dmg, zip, tar.gz and pkg are supported.`,
      });
    }
    const fs = yield* FileSystem.FileSystem;
    const keptDir = yield* fs.makeTempDirectory({ prefix: "better-update-run-" });
    yield* Effect.gen(function* () {
      const target = yield* placeMacosTarget(params, keptDir);
      yield* printHuman(
        params.format === "pkg"
          ? "Opening the installer package..."
          : `Launching ${path.basename(target)}...`,
      );
      yield* openOnMac(target);
      yield* printHumanKeyValue([[params.format === "pkg" ? "Package" : "App", target]]);
    }).pipe(
      Effect.onError(() => Effect.ignore(fs.remove(keptDir, { recursive: true, force: true }))),
    );
    return undefined;
  });

const runForPlatform = (
  platform: BuildPlatform,
  params: IosRunParams & AndroidRunParams & MacosRunParams,
) => {
  if (platform === "ios") {
    return runIos(params);
  }
  return platform === "android" ? runAndroid(params) : runMacos(params);
};

export const runBuildCommand = Command.make(
  "run",
  {
    id: Argument.String("id").pipe(
      Argument.withDescription("Build ID (or use --latest)"),
      optionalArgument,
    ),
    latest: Flag.Boolean("latest").pipe(
      Flag.withDescription("Pick the most recent build for --platform"),
      Flag.withDefault(false),
    ),
    platform: Flag.Literals("platform", ["ios", "android", "macos"]).pipe(
      Flag.withDescription("Platform filter (required with --latest)"),
      optionalFlag,
    ),
    simulator: Flag.String("simulator").pipe(
      Flag.withDescription("iOS simulator name or UDID; booted when it is not running"),
      optionalFlag,
    ),
    "device-id": Flag.String("device-id").pipe(
      Flag.withDescription(
        "Install an iOS .ipa on the device with this UDID, via xcrun devicectl; implies --device",
      ),
      optionalFlag,
    ),
    device: Flag.Boolean("device").pipe(
      Flag.withDescription(
        "Install an iOS .ipa on a real device, not a simulator; needs --device-id",
      ),
      Flag.withDefault(false),
    ),
    emulator: Flag.String("emulator").pipe(
      Flag.withDescription("Android adb serial (emulator or device)"),
      optionalFlag,
    ),
    package: Flag.String("package").pipe(
      Flag.withDescription("Android package name override (used when aapt/aapt2 is unavailable)"),
      optionalFlag,
    ),
  },
  (args) =>
    Effect.scoped(
      Effect.gen(function* () {
        const api = yield* apiClient;
        const build = yield* resolveBuild({
          api,
          id: args.id,
          latest: args.latest,
          platform: args.platform,
        });
        const { artifact } = build;
        if (!artifact) {
          return yield* new UploadFailedError({
            message: `Build ${build.id} has no artifact yet.`,
          });
        }
        const { platform } = build;
        if (platform === "windows" || platform === "linux") {
          return yield* new InvalidArgumentError({
            message: `Build ${build.id} is a ${platform} build; \`builds run\` installs iOS, Android and macOS builds. Download it with \`better-update builds download ${build.id}\`.`,
          });
        }
        const link = yield* api.builds.getInstallLink({ params: { id: build.id } });
        // An `.aab` build installs through its universal APK companion when
        // one was attached; the bundle itself is Play-only.
        const installable =
          artifact.format === "aab" && build.installArtifact && link.installUrl
            ? {
                url: link.installUrl,
                format: "apk" as const,
                byteSize: build.installArtifact.byteSize,
              }
            : { url: link.artifactUrl, format: artifact.format, byteSize: artifact.byteSize };
        const deviceUdid =
          platform === "ios"
            ? yield* resolveIosDevice({
                format: installable.format,
                useDevice: args.device,
                deviceId: args["device-id"],
              })
            : undefined;
        const tempDir = yield* acquireBuildTempDir;
        const artifactPath = path.join(tempDir, `artifact.${installable.format}`);
        yield* printHuman(
          `Downloading ${installable.format} artifact (${String(installable.byteSize)} bytes)...`,
        );
        yield* downloadToFile({
          url: installable.url,
          outputPath: artifactPath,
          label: "artifact",
        });

        yield* runForPlatform(platform, {
          tempDir,
          artifactPath,
          format: installable.format,
          simulatorSelector: args.simulator,
          deviceUdid,
          emulatorSelector: args.emulator,
          packageOverride: args.package,
        });
        return {
          buildId: build.id,
          platform: build.platform,
          format: installable.format,
          installed: true,
        };
      }),
    ).pipe(runCommand({ json: "value" })),
).pipe(
  Command.withDescription(
    "Install and launch a build on a simulator/emulator, a device, or this Mac",
  ),
);
