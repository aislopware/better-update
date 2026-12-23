/**
 * electron-updater channel files, rendered from stored release rows. Pure.
 *
 * - macOS `<channel>-mac.yml`: the newest `.zip` version (Squirrel.Mac
 *   installs only zips), its arm64-only zip and its other one — the updater
 *   gives Apple silicon the file whose name says `arm64`.
 * - Windows `<channel>.yml`: the newest NSIS `.exe` version that has an x64
 *   installer, one installer per architecture. The updater prefers the URL
 *   naming `process.arch` but takes any other when there is none, so a version
 *   released for arm64 alone would break x64 machines.
 * - Linux `<channel>-linux[-arm64|-arm|-ia32].yml`, one file per CPU
 *   architecture: the newest version's AppImage, deb and rpm (the updater
 *   takes the AppImage, or the package type the app was installed as).
 *
 * Staged rollout is the client-side `stagingPercentage`. A channel file has one
 * for all its files, so a version is staged by the lowest percentage among them.
 * `minimumSystemVersion` is the kernel version the updater compares `os.release()` with.
 *
 * `minimumSupportedVersion` is ours, not electron-updater's (which passes
 * unknown keys through to the app): the newest critical release's version. An
 * app older than it treats the update as required, so a critical release stays
 * required after later, non-critical ones replace it at the top of the file.
 * It counts once fully rolled out: before that, most installs cannot get it.
 */
import type { DesktopArch, DesktopArtifactFormat, DesktopPlatform } from "@better-update/api";

import {
  electronMinimumSystemVersion,
  embeddedBlockMapSize,
  entryArchitectures,
  feedDownloadPath,
  runsOn,
} from "./desktop-feed-files";

import type { DesktopFeedEntry } from "../desktop-release-models";

const CHANNEL = "(?<channel>[a-z0-9][a-z0-9._-]{0,39})";

const MAC_FILE = new RegExp(`^${CHANNEL}-mac\\.yml$`, "u");
const LINUX_FILE = new RegExp(`^${CHANNEL}-linux(?<arch>-arm64|-arm|-ia32)?\\.yml$`, "u");
// Windows has no platform suffix ("for historical reasons", electron-updater).
const WINDOWS_FILE = new RegExp(`^${CHANNEL}\\.yml$`, "u");

/** electron-updater names Linux channel files after `process.arch`; `arm` is armv7l. */
const LINUX_ARCH: Readonly<Record<string, DesktopArch>> = {
  "": "x64",
  "-arm64": "arm64",
  "-arm": "armv7l",
  "-ia32": "ia32",
};

/** What one electron-updater channel file serves. */
export interface ElectronFeedFile {
  readonly channel: string;
  /** Formats the platform's updaters install, preferred first. */
  readonly formats: readonly DesktopArtifactFormat[];
  /** Linux: the architecture the file is for. */
  readonly arch?: DesktopArch;
  /** Windows: the architecture a version must cover to be served, if any version does. */
  readonly anchorArch?: DesktopArch;
}

/** The channel file a request names, or undefined when it is not one of `platform`'s. */
export const parseElectronFeedFile = (
  platform: DesktopPlatform,
  fileName: string,
): ElectronFeedFile | undefined => {
  if (platform === "macos") {
    const channel = MAC_FILE.exec(fileName)?.groups?.["channel"];
    return channel === undefined ? undefined : { channel, formats: ["zip"] };
  }
  if (platform === "linux") {
    const groups = LINUX_FILE.exec(fileName)?.groups;
    const channel = groups?.["channel"];
    // eslint-disable-next-line eslint-js/no-restricted-syntax -- no suffix is x64's file
    const arch = LINUX_ARCH[groups?.["arch"] ?? ""];
    return channel === undefined || arch === undefined
      ? undefined
      : { channel, formats: ["appimage", "deb", "rpm"], arch };
  }
  const channel = WINDOWS_FILE.exec(fileName)?.groups?.["channel"];
  return channel === undefined ? undefined : { channel, formats: ["exe"], anchorArch: "x64" };
};

export interface ElectronRelease {
  readonly version: string;
  /** The version's newest file per format and architecture set, the one that chose it first. */
  readonly files: readonly [DesktopFeedEntry, ...DesktopFeedEntry[]];
  /** The version of the newest critical release up to this one, when there is one. */
  readonly minimumSupportedVersion?: string;
}

/**
 * What makes two files of one version alternatives rather than duplicates:
 * on a Mac, being arm64-only or not (the updater splits on `arm64` alone);
 * elsewhere, the format and the architectures.
 */
const fileKey = (entry: DesktopFeedEntry): string => {
  const architectures = entryArchitectures(entry);
  if (entry.platform === "macos") {
    return architectures.length === 1 && architectures[0] === "arm64" ? "arm64" : "other";
  }
  return `${entry.artifactFormat}:${[...architectures].toSorted().join(",")}`;
};

type FeedFileFilter = Pick<ElectronFeedFile, "formats" | "arch" | "anchorArch">;

/** Releases electron-updater can install from `file`: it compares app versions. */
const installableFrom = (entries: readonly DesktopFeedEntry[], file: FeedFileFilter) =>
  entries.filter(
    (entry) =>
      file.formats.includes(entry.artifactFormat) &&
      entry.appVersion !== null &&
      (file.arch === undefined || runsOn(entry, file.arch)),
  );

/** Whether `entry` was released before `other`, in the order feeds list releases. */
const isOlder = (entry: DesktopFeedEntry, other: DesktopFeedEntry): boolean =>
  entry.createdAt === other.createdAt ? entry.id < other.id : entry.createdAt < other.createdAt;

/** The share of installs a channel file offers its version to. */
const stagingPercentage = (files: ElectronRelease["files"]): number =>
  Math.min(...files.map((entry) => entry.rolloutPercentage));

/**
 * Whether the served version satisfies `critical`: a release after it does; its
 * own version does unless only part of the installs can get it.
 */
const satisfiesCritical = (served: ElectronRelease["files"], critical: DesktopFeedEntry): boolean =>
  critical.appVersion === served[0].appVersion
    ? stagingPercentage(served) === 100
    : isOlder(critical, served[0]);

/**
 * The newest version `file` can serve and that version's files. `entries` are
 * the channel's newest releases and `critical` its fully rolled-out critical
 * ones, which may be older than every one of them; both newest first.
 */
export const pickElectronRelease = (
  entries: readonly DesktopFeedEntry[],
  critical: readonly DesktopFeedEntry[],
  file: FeedFileFilter,
): ElectronRelease | undefined => {
  const candidates = installableFrom(entries, file);
  const { anchorArch } = file;
  const served =
    (anchorArch === undefined
      ? undefined
      : candidates.find((entry) => runsOn(entry, anchorArch))) ?? candidates[0];
  const version = served?.appVersion;
  if (served === undefined || version === undefined || version === null) {
    return undefined;
  }
  const alternatives = candidates
    .filter((entry) => entry.appVersion === version)
    .reduce<readonly DesktopFeedEntry[]>(
      (picked, entry) =>
        picked.some((chosen) => fileKey(chosen) === fileKey(entry)) ? picked : [...picked, entry],
      [],
    );
  const files = [served, ...alternatives.filter((entry) => entry !== served)] as const;
  const minimumSupportedVersion = installableFrom(critical, file).find((entry) =>
    satisfiesCritical(files, entry),
  )?.appVersion;
  return {
    version,
    files,
    ...(typeof minimumSupportedVersion === "string" ? { minimumSupportedVersion } : {}),
  };
};

/** YAML is a superset of JSON, so JSON string literals are valid scalars. */
const yamlString = (value: string): string => JSON.stringify(value);

export const renderElectronYml = ({
  version,
  files,
  minimumSupportedVersion,
}: ElectronRelease): string => {
  const [newest] = files;
  const percentage = stagingPercentage(files);
  // Files of one version share one minimum; whichever build recorded it.
  const minimumSystemVersion = files
    .map((entry) => electronMinimumSystemVersion(entry))
    .find((minimum) => minimum !== undefined);
  return [
    `version: ${yamlString(version)}`,
    "files:",
    ...files.flatMap((entry) => {
      const blockMapSize = embeddedBlockMapSize(entry);
      return [
        `  - url: ${yamlString(feedDownloadPath(entry))}`,
        `    sha512: ${yamlString(entry.sha512)}`,
        `    size: ${String(entry.byteSize)}`,
        ...(blockMapSize === undefined ? [] : [`    blockMapSize: ${String(blockMapSize)}`]),
      ];
    }),
    // Pre-`files` clients read the single top-level file.
    `path: ${yamlString(feedDownloadPath(newest))}`,
    `sha512: ${yamlString(newest.sha512)}`,
    `releaseDate: ${yamlString(newest.createdAt)}`,
    ...(newest.releaseNotes === null ? [] : [`releaseNotes: ${yamlString(newest.releaseNotes)}`]),
    ...(minimumSystemVersion === undefined
      ? []
      : [`minimumSystemVersion: ${yamlString(minimumSystemVersion)}`]),
    ...(percentage < 100 ? [`stagingPercentage: ${String(percentage)}`] : []),
    ...(minimumSupportedVersion === undefined
      ? []
      : [`minimumSupportedVersion: ${yamlString(minimumSupportedVersion)}`]),
    "",
  ].join("\n");
};
