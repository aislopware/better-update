import { Effect, Result, Semaphore } from "effect";

import { isAuthError } from "../lib/auth-errors";
import { describeFailure } from "../lib/describe-failure";
import { warnIgnoredEasFields } from "../lib/eas-ignored-fields";
import { InvalidArgumentError, PartialCompletionError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { platformLogPrefix, withLogPrefix } from "../lib/log-prefix";
import { printHuman } from "../lib/output";
import { OutputMode } from "../lib/output-mode";
import { ensureRepoClean } from "../lib/repo-clean";
import { resolveProfileName } from "../lib/resolve-profile-name";
import { CliRuntime } from "../services/cli-runtime";
import { runBuildWorkflow } from "./build-workflow";

import type { Platform } from "../lib/build-profile";
import type { RunBuildWorkflowOptions } from "./build-workflow";

export type RunBuildWorkflowAllOptions = Omit<RunBuildWorkflowOptions, "platform" | "mutex">;

interface PlatformFailure {
  readonly platform: Platform;
  readonly error: unknown;
}

/**
 * The summary printed before the first failure is re-raised. The command
 * boundary prints that one with its hint, so only the others are spelled out.
 */
export const describeBuildFailures = (failures: readonly PlatformFailure[]): readonly string[] => {
  const [first, ...others] = failures;
  const platforms = failures.map((failure) => failure.platform).join(", ");
  return [
    first !== undefined && others.length > 0
      ? `Build failed for: ${platforms} (the ${first.platform} error is printed last)`
      : `Build failed for: ${platforms}`,
    ...others.map((other) => `${platformLogPrefix(other.platform)}${describeFailure(other.error)}`),
  ];
};

/**
 * What `--platform all` fails with, or undefined when both builds are done. A
 * refused login stays bare only when it stopped both, because `runCommand` then
 * logs in and builds both again; the other platform's build must not be stored,
 * or submitted, a second time.
 */
export const combinedBuildFailure = (
  platforms: readonly Platform[],
  failures: readonly PlatformFailure[],
): unknown => {
  const [first] = failures;
  if (first === undefined || !isAuthError(first.error)) {
    return first?.error;
  }
  if (
    platforms.every((platform) =>
      failures.some((failure) => failure.platform === platform && isAuthError(failure.error)),
    )
  ) {
    return first.error;
  }
  const failed = failures.map((failure) => failure.platform);
  const finished = platforms.filter((platform) => !failed.includes(platform));
  const detail = [
    ...finished.map((platform) => `The ${platform} build is done.`),
    finished.length === 0
      ? "Sign in, then build again."
      : `Sign in, then build again with --platform ${first.platform}.`,
  ].join(" ");
  return new PartialCompletionError({
    message: `${formatCause(first.error)}\n${detail}`,
    failure: first.error,
    data: { finished, failed },
    detail,
  });
};

/**
 * `build --platform all`: run the iOS and Android builds IN PARALLEL, each as
 * a full {@link runBuildWorkflow} fiber tagged with a `[ios]` / `[android]`
 * output prefix. Shared preflight (dirty-tree gate, profile pick)
 * runs once up front; a mutex serializes the sections the two fibers must not
 * enter together (app.json autoIncrement, interactive credential setup,
 * auto-submit). Both builds always run to completion — a failure on one
 * platform is reported at the end instead of interrupting the other.
 */
export const runBuildWorkflowAll = (options: RunBuildWorkflowAllOptions) =>
  Effect.gen(function* () {
    const mode = yield* OutputMode;
    if (mode.json) {
      return yield* new InvalidArgumentError({
        message:
          "--platform all runs two builds and cannot emit a single JSON envelope. Run --platform ios and --platform android separately with --json.",
      });
    }
    if (options.output !== undefined) {
      return yield* new InvalidArgumentError({
        message:
          "--output targets a single artifact but --platform all produces two. Run per-platform builds to export artifacts.",
      });
    }

    const runtime = yield* CliRuntime;
    const userCwd = yield* runtime.cwd;

    // Gate the REAL working tree once, up front. The per-platform runs get
    // allowDirty: the first platform's autoIncrement legitimately dirties
    // app.json before the second platform's gate would run.
    yield* ensureRepoClean({
      projectRoot: userCwd,
      allowDirty: options.allowDirty ?? false,
      label: "build",
    });

    // Resolve the profile once so an interactive picker prompts once, not twice.
    const profileName = yield* resolveProfileName(userCwd, options.profileName);
    yield* warnIgnoredEasFields(userCwd, profileName);

    const mutex = yield* Semaphore.make(1);
    const runPlatform = (platform: Platform) =>
      runBuildWorkflow({
        ...options,
        platform,
        profileName,
        allowDirty: true,
        // Each platform clears Metro's cache before staging (idempotent, and
        // minutes before either Metro starts) and bypasses Gradle's cache.
        mutex,
      }).pipe(withLogPrefix(platformLogPrefix(platform)), Effect.result);

    yield* printHuman(`Building ios and android in parallel (profile "${profileName}")…`);
    const [iosOutcome, androidOutcome] = yield* Effect.all(
      [runPlatform("ios"), runPlatform("android")],
      { concurrency: 2 },
    );

    const failures = [
      { platform: "ios" as const, outcome: iosOutcome },
      { platform: "android" as const, outcome: androidOutcome },
    ].flatMap((entry) =>
      Result.isFailure(entry.outcome)
        ? [{ platform: entry.platform, error: entry.outcome.failure }]
        : [],
    );
    const failure = combinedBuildFailure(["ios", "android"], failures);
    yield* printHuman("");
    if (failure !== undefined) {
      yield* Effect.forEach(describeBuildFailures(failures), printHuman);
      return yield* Effect.fail(failure);
    }
    yield* printHuman("Both platform builds completed.");
  });
