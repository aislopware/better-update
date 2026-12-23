import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { openVaultSessionInteractive } from "../../../application/credential-cipher";
import { exitCodeOverrides } from "../../../lib/command-errors";
import {
  mergeCredentialsJson,
  readCredentialsJsonRecord,
  writeCredentialsJson,
} from "../../../lib/credentials-json";
import { printHuman, printHumanTable } from "../../../lib/output";
import { optionalFlag } from "../../../lib/params";
import { readOptionalProfile } from "../../../lib/profile-env";
import { runCommand } from "../../../lib/run-command";
import { printWarn } from "../../../lib/warning-style";
import { apiClient } from "../../../services/api-client";
import { CliRuntime } from "../../../services/cli-runtime";
import { ensureGitignoreEntries, resolveKeysDir, writeArtifact } from "./helpers";
import { downloadAndroid, selectAndroid } from "./pull-android";
import { assertNoPendingRotation, readAppIdentifier, readLinkedProjectId } from "./pull-context";
import { downloadIos, selectIos } from "./pull-ios";

import type { Platform } from "../../../lib/build-profile";
import type { PulledFile, PullRow } from "./helpers";
import type { PullContext, Selected } from "./pull-context";

interface PullArgs {
  readonly platform: "all" | Platform;
  readonly profile: string | undefined;
  readonly keysDir: string;
  readonly skipGitignore: boolean;
}

const NOTHING: Selected<never> = { warnings: [] };

const PLATFORM_LABELS = { ios: "iOS", android: "Android" } as const;

/**
 * The platforms to pull. `--platform all` leaves out one the project does not seem to
 * build: it names an identifier for the other platform only.
 */
const platformsToPull = (
  platform: PullArgs["platform"],
  apps: Readonly<Record<Platform, string | undefined>>,
): readonly Platform[] => {
  if (platform !== "all") {
    return [platform];
  }
  const built = (["ios", "android"] as const).filter((item) => apps[item] !== undefined);
  return built.length === 0 ? ["ios", "android"] : built;
};

/** A skipped platform may still be built: its app id can be set in a build profile alone. */
const skippedWarning = (platform: Platform, profile: string | undefined): string => {
  const label = PLATFORM_LABELS[platform];
  return profile === undefined
    ? `${label} was skipped: the project names no ${label} app id. If a build profile in eas.json sets it, pass --profile <name>, or pass --platform ${platform}.`
    : `${label} was skipped: neither the project nor the build profile "${profile}" names an ${label} app id. To pull it anyway, pass --platform ${platform}.`;
};

/** Everything the run depends on, read before the first request and the first write. */
const readContext = (projectRoot: string, args: PullArgs) =>
  Effect.gen(function* () {
    const keysDir = yield* resolveKeysDir(projectRoot, args.keysDir, args.skipGitignore);
    const existing = yield* readCredentialsJsonRecord(projectRoot);
    const profile = yield* readOptionalProfile(projectRoot, args.profile);
    const ctx: PullContext = {
      api: yield* apiClient,
      projectId: yield* readLinkedProjectId(projectRoot),
      profile,
      keysDir,
      hasCredentialsJson: existing !== undefined,
    };
    const apps = {
      ios: yield* readAppIdentifier(projectRoot, "ios", profile),
      android: yield* readAppIdentifier(projectRoot, "android", profile),
    };
    const platforms = platformsToPull(args.platform, apps);
    const warnings =
      args.platform === "all"
        ? (["ios", "android"] as const)
            .filter((item) => !platforms.includes(item))
            .map((item) => skippedWarning(item, args.profile))
        : [];
    return { ctx, existing, apps, platforms, warnings };
  });

/** Write the pulled files and credentials.json; nothing has been written before this. */
const writePulled = (params: {
  readonly projectRoot: string;
  readonly keysDir: string;
  readonly skipGitignore: boolean;
  readonly files: readonly PulledFile[];
  readonly data: Record<string, unknown>;
}) =>
  Effect.gen(function* () {
    const { projectRoot } = params;
    // Before the first key file, so a write that fails halfway leaves none for `git add`.
    if (!params.skipGitignore) {
      const added = yield* ensureGitignoreEntries(projectRoot, [
        "credentials.json",
        `${params.keysDir}/`,
      ]);
      if (added.length > 0) {
        yield* printHuman(`Added to .gitignore: ${added.join(", ")}`);
      }
    }
    yield* Effect.forEach(params.files, (file) => writeArtifact(projectRoot, file), {
      discard: true,
    });
    return yield* writeCredentialsJson(projectRoot, params.data);
  });

export const runPull = (args: PullArgs) =>
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    const projectRoot = yield* runtime.cwd;
    const { ctx, existing, apps, platforms, ...context } = yield* readContext(projectRoot, args);
    yield* assertNoPendingRotation(ctx.api);

    // One platform after the other: either may prompt.
    const ios = platforms.includes("ios") ? yield* selectIos(ctx, apps.ios) : NOTHING;
    const android = platforms.includes("android")
      ? yield* selectAndroid(ctx, apps.android)
      : NOTHING;
    const skipped = [...context.warnings, ...ios.warnings, ...android.warnings];
    if (ios.selection === undefined && android.selection === undefined) {
      yield* Effect.forEach(skipped, printWarn, { discard: true });
      yield* printHuman(
        `No ${args.platform} credentials to pull.${existing === undefined ? "" : " credentials.json was left unchanged."}`,
      );
      return { pulled: 0, items: [] as readonly PullRow[], warnings: skipped };
    }

    const session = yield* openVaultSessionInteractive(ctx.api);
    const iosPulled = ios.selection && (yield* downloadIos(ctx, session, ios.selection));
    const androidPulled =
      android.selection && (yield* downloadAndroid(ctx, session, android.selection));
    const pulled = [iosPulled, androidPulled].filter((result) => result !== undefined);
    const files = pulled.flatMap((result) => result.files);
    const warnings = [...skipped, ...pulled.flatMap((result) => result.warnings)];

    const outPath = yield* writePulled({
      projectRoot,
      keysDir: ctx.keysDir,
      skipGitignore: args.skipGitignore,
      files,
      data: mergeCredentialsJson(
        existing ?? {},
        compact({ ios: iosPulled?.entry, android: androidPulled?.entry }),
      ),
    });

    const items = files.map((file) => file.row);
    yield* printHumanTable(
      ["Type", "App", "Distribution", "Path", "ID"],
      items.map((row) => [
        row.type,
        row.appId ?? "-",
        row.distributionType ?? "-",
        row.path,
        row.id,
      ]),
    );
    yield* Effect.forEach(warnings, printWarn, { discard: true });
    yield* printHuman("");
    yield* printHuman(`credentials.json written to ${outPath}`);
    return { pulled: items.length, path: outPath, items, warnings };
  });

export const pullCommand = Command.make(
  "pull",
  {
    platform: Flag.Literals("platform", ["ios", "android", "all"]).pipe(
      Flag.withDescription("Limit to a single platform"),
      Flag.withDefault("all"),
    ),
    profile: Flag.String("profile").pipe(
      Flag.withDescription(
        "eas.json build profile that picks the iOS distribution type (needed without prompts when the app has several)",
      ),
      optionalFlag,
    ),
    "keys-dir": Flag.String("keys-dir").pipe(
      Flag.withDescription("Directory (relative to project root) for downloaded key files"),
      Flag.withDefault("credentials"),
    ),
    "skip-gitignore": Flag.Boolean("skip-gitignore").pipe(
      Flag.withDescription("Skip auto-appending credentials.json/keys-dir to .gitignore"),
      Flag.withDefault(false),
    ),
  },
  (args) =>
    runPull({
      platform: args.platform,
      profile: args.profile,
      keysDir: args["keys-dir"],
      skipGitignore: args["skip-gitignore"],
    }).pipe(runCommand({ json: "value" })),
).pipe(
  Command.withDescription(
    "Download this project's signing credentials into a local credentials.json",
  ),
  Command.provide(exitCodeOverrides({ CredentialValidationError: 5 })),
);
