import nodePath from "node:path";

import { compact, isRecord } from "@better-update/type-guards";
// A default import: Node cannot find the named exports of this CommonJS module.
import configPlugins from "@expo/config-plugins";
import { FileSystem, Data, Effect, Option } from "effect";
import { ChildProcess } from "effect/process";
import ignore from "ignore";

import type { ChildProcessSpawner } from "effect/process";

import { CliRuntime } from "../services/cli-runtime";
import { runExitCode, runTextOrFail } from "./child-process";

import type { Platform } from "./build-profile";

export class FingerprintError extends Data.TaggedError("FingerprintError")<{
  readonly message: string;
}> {}

/**
 * Expo workflow for a platform, as `expo-updates`' `resolveWorkflowAsync`
 * decides it. It drives the fingerprint `ignorePaths`: a managed project hashes
 * the same whether or not it has been prebuilt.
 */
export type Workflow = "managed" | "generic";

/**
 * One hashed input. `@expo/fingerprint` also returns the `contents` it hashed;
 * those are left out because the resolved app config among them holds the values
 * of the project's environment variables.
 */
export interface FingerprintSource {
  readonly type: string;
  /** Present on `file`/`dir` sources — the project-relative path. */
  readonly filePath?: string;
  /** Present on `contents` sources — the stable content-group id (e.g. `expoConfig`). */
  readonly id?: string;
  readonly reasons: readonly string[];
  readonly hash: string | null;
}

export interface FingerprintResult {
  readonly hash: string;
  readonly sources: readonly FingerprintSource[];
}

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const toSource = (raw: Record<string, unknown>): FingerprintSource => {
  const { hash, reasons } = raw;
  return {
    type: asString(raw["type"]) ?? "unknown",
    ...compact({ filePath: asString(raw["filePath"]), id: asString(raw["id"]) }),
    reasons: Array.isArray(reasons)
      ? reasons.filter((reason): reason is string => typeof reason === "string")
      : [],
    hash: typeof hash === "string" ? hash : null,
  };
};

/** Whether the `.gitignore` files on the way down to `marker` exclude it. */
const isIgnoredWithoutGit = (projectRoot: string, marker: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const segments = marker.split("/");
    const match = yield* Effect.findFirst(segments, (_segment, depth) =>
      fs.readFileString(nodePath.join(projectRoot, ...segments.slice(0, depth), ".gitignore")).pipe(
        Effect.map((rules) => ignore().add(rules).ignores(segments.slice(depth).join("/"))),
        Effect.orElseSucceed(() => false),
      ),
    );
    return Option.isSome(match);
  });

/** `git check-ignore`: 0 is ignored, 1 is not, anything else is no usable repository. */
const isGitIgnored = (projectRoot: string, marker: string) =>
  runExitCode(
    ChildProcess.make("git", ["check-ignore", "-q", marker], {
      cwd: projectRoot,
      stdin: "ignore",
    }),
  ).pipe(
    Effect.flatMap((code) =>
      code === 0 || code === 1
        ? Effect.succeed(code === 0)
        : isIgnoredWithoutGit(projectRoot, marker),
    ),
    Effect.catch(() => isIgnoredWithoutGit(projectRoot, marker)),
  );

/** The files whose presence makes a platform's native directory the project's own. */
const nativeMarkers = (projectRoot: string, platform: Platform) => {
  if (platform === "android") {
    return Effect.succeed(["android/app/build.gradle", "android/app/src/main/AndroidManifest.xml"]);
  }
  // `getPBXProjectPath`, which expo-updates calls, takes the first of these too,
  // but warns when there are more. It throws when there is none.
  return Effect.try(() => configPlugins.IOSConfig.Paths.getAllPBXProjectPaths(projectRoot)).pipe(
    Effect.orElseSucceed((): string[] => []),
    Effect.map((projects) =>
      projects
        .slice(0, 1)
        .map((project) =>
          nodePath.relative(projectRoot, project).split(nodePath.sep).join(nodePath.posix.sep),
        ),
    ),
  );
};

/**
 * Port of `expo-updates`' `resolveWorkflowAsync`: `generic` (bare) when a native
 * marker file exists and git does not ignore it, otherwise `managed`. An ignored
 * `ios/` or `android/` is the output of a local prebuild, which a clean checkout
 * does not have.
 */
export const resolveExpoWorkflow = (
  projectRoot: string,
  platform: Platform,
): Effect.Effect<
  Workflow,
  never,
  FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const markers = yield* nativeMarkers(projectRoot, platform);
    const ownMarker = yield* Effect.findFirst(markers, (marker) =>
      Effect.gen(function* () {
        const exists = yield* fs
          .exists(nodePath.join(projectRoot, marker))
          .pipe(Effect.orElseSucceed(() => false));
        return exists && !(yield* isGitIgnored(projectRoot, marker));
      }),
    );
    return Option.isSome(ownMarker) ? "generic" : "managed";
  });

export interface FingerprintArgsOptions {
  /**
   * Restrict the fingerprint to a single platform, mirroring EAS
   * (`createFingerprintAsync` always passes `platforms: [platform]`). When
   * omitted, `@expo/fingerprint` hashes BOTH platforms — which diverges from the
   * per-platform device RTV, so callers resolving a `fingerprint`-policy RTV
   * MUST pass this.
   */
  readonly platform?: Platform;
  /**
   * Workflow for the platform. In the `managed` workflow EAS ignores the native
   * directories (`android/**`, `ios/**`) so the fingerprint is identical whether
   * or not the project has been prebuilt. Ignored when `platform` is omitted.
   */
  readonly workflow?: Workflow;
}

export interface RunFingerprintOptions extends FingerprintArgsOptions {
  readonly projectRoot: string;
  /**
   * The variables pulled for the project, on top of the shell's. The hash covers
   * the resolved app config, and the native build that embeds the device's hash
   * runs with them. Pass `{}` only to hash with the shell environment alone.
   */
  readonly envVars: Readonly<Record<string, string>>;
}

const MANAGED_FINGERPRINT_IGNORE_PATHS: readonly string[] = ["android/**/*", "ios/**/*"];

/**
 * Build the `@expo/fingerprint` CLI args, threading EAS's per-platform +
 * managed-workflow options through the `fingerprint:generate` subcommand's flags
 * (`--platform`, `--ignore-path`). A combined-platform hash (no `--platform`) or a
 * managed hash that includes the native dirs would not match the per-platform
 * device RTV that stock `expo-updates` computes, so we replicate EAS's
 * `createFingerprintAsync` invocation exactly.
 *
 * The `fingerprint:generate` command name is REQUIRED: @expo/fingerprint's CLI
 * (>=0.13) only parses `--platform`/`--ignore-path` under the named subcommand.
 * The bare `@expo/fingerprint <root>` form routes to the legacy CLI, which treats
 * those flags as positional fingerprint-files-to-diff and errors. The subcommand
 * yields a byte-identical hash to the bare form when no flags are passed.
 */
export const fingerprintCliArgs = (
  projectRoot: string,
  options: FingerprintArgsOptions,
): readonly string[] => {
  const args = ["@expo/fingerprint", "fingerprint:generate", projectRoot];
  if (options.platform !== undefined) {
    args.push("--platform", options.platform);
    if (options.workflow === "managed") {
      for (const ignorePath of MANAGED_FINGERPRINT_IGNORE_PATHS) {
        args.push("--ignore-path", ignorePath);
      }
    }
  }
  return args;
};

export const runFingerprintFull = ({
  projectRoot,
  envVars,
  ...options
}: RunFingerprintOptions): Effect.Effect<
  FingerprintResult,
  FingerprintError,
  ChildProcessSpawner.ChildProcessSpawner | CliRuntime
> =>
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    const cmd = ChildProcess.make("bunx", fingerprintCliArgs(projectRoot, options)).pipe(
      ChildProcess.setCwd(projectRoot),
      ChildProcess.setEnv(yield* runtime.commandEnvironment(envVars)),
    );
    const stdout = yield* runTextOrFail(cmd).pipe(
      Effect.mapError(
        (cause) =>
          new FingerprintError({
            message: `Failed to run "@expo/fingerprint": ${cause.message}`,
          }),
      ),
    );

    const parsed = yield* Effect.try({
      try: (): unknown => JSON.parse(stdout),
      catch: () =>
        new FingerprintError({
          message: "Failed to parse @expo/fingerprint output as JSON.",
        }),
    });

    if (!isRecord(parsed)) {
      return yield* new FingerprintError({
        message: "@expo/fingerprint output was not a JSON object.",
      });
    }

    const { hash } = parsed;
    if (typeof hash !== "string" || hash.length === 0) {
      return yield* new FingerprintError({
        message: '@expo/fingerprint output did not contain a "hash" string field.',
      });
    }

    const { sources } = parsed;
    return {
      hash,
      sources: Array.isArray(sources) ? sources.filter(isRecord).map(toSource) : [],
    };
  });

/** A per-platform `@expo/fingerprint` run, usually memoized with `Effect.cached`. */
export type FingerprintRun = Effect.Effect<
  FingerprintResult,
  FingerprintError,
  ChildProcessSpawner.ChildProcessSpawner | CliRuntime | FileSystem.FileSystem
>;

/**
 * Compute the per-platform fingerprint the way EAS does: detect the workflow,
 * then run `@expo/fingerprint` with `--platform <platform>` and (for the managed
 * workflow) the native-dir `--ignore-path` filters. This is the hash that
 * becomes the `fingerprint`-policy runtimeVersion, so it MUST match the device's
 * per-platform RTV — use this rather than the bare {@link runFingerprintFull}
 * for anything that feeds a fingerprint RTV.
 */
export const runFingerprintForPlatform = (params: {
  readonly projectRoot: string;
  readonly platform: Platform;
  readonly envVars: Readonly<Record<string, string>>;
}): FingerprintRun =>
  Effect.gen(function* () {
    const workflow = yield* resolveExpoWorkflow(params.projectRoot, params.platform);
    return yield* runFingerprintFull({ ...params, workflow });
  });
