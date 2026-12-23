import { randomUUID } from "node:crypto";

import { Effect } from "effect";

import type { FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { wrapUnlessAuthError } from "../lib/auth-errors";
import { pullEnvVars } from "../lib/env-exporter";
import { PartialCompletionError, UpdateRollbackError } from "../lib/exit-codes";
import { extractSlug, readExpoConfig } from "../lib/expo-config";
import { formatCause } from "../lib/format-error";
import { readProjectId } from "../lib/project-link";
import { runtimeOverrideConflict } from "../lib/revert-target";
import { noteIfInterrupted, runInOrder } from "../lib/run-in-order";
import { resolveUpdatePlatforms } from "../lib/update-platforms";
import { apiClient } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { resolveConfigRuntimeVersion } from "./config-runtime-versions";
import { resolveRollbackDirective } from "./rollback-directive";
import { confirmRollbackTargets } from "./rollback-target-check";

import type { Platform } from "../lib/build-profile";
import type {
  AuthRequiredError,
  InteractiveProhibitedError,
  BuildProfileError,
  EnvExportError,
  ProjectNotLinkedError,
  RuntimeVersionError,
} from "../lib/exit-codes";
import type { OutputMode } from "../lib/output-mode";
import type { PromptServices } from "../lib/prompts";
import type { PlatformRuntimeVersions } from "../lib/revert-target";
import type { UpdatePlatformOption } from "../lib/update-platforms";
import type { ApiClientService } from "../services/api-client";
import type { DeviceUnlockMemo } from "../services/device-unlock-memo";
import type { IdentityStore } from "../services/identity-store";
import type { RollbackDirectiveOptions } from "./rollback-directive";
import type { RollbackTarget } from "./rollback-target-check";

interface CreateRollbackParams {
  readonly branch: string;
  readonly branchId: string | undefined;
  readonly projectId: string;
  readonly projectSlug: string;
  readonly runtimeVersion: string;
  readonly platform: Platform;
  readonly message: string;
  readonly groupId: string;
  /** `undefined` lets the server date and render an unsigned rollback. */
  readonly directiveBody: string | undefined;
  readonly signature: string | undefined;
  readonly certificateChain: string | undefined;
}

export interface RollbackResultItem {
  readonly platform: Platform;
  readonly updateId: string;
  readonly runtimeVersion: string;
  /** When the directive is dated: devices only follow it when that is newer than what they run. */
  readonly commitTime: string;
}

export interface RunUpdateRollbackOptions extends RollbackDirectiveOptions {
  readonly branch: string;
  // The branch's id when the caller already resolved it, else looked up here. The
  // name alone goes through the channel of that name, which may be missing or
  // serve another branch.
  readonly branchId: string | undefined;
  readonly platform: UpdatePlatformOption;
  readonly environment: string;
  readonly message: string | undefined;
  // Runtime version to roll back instead of the config's (`--runtime-version`).
  // Refused across platforms that resolve different runtimes (`nativeVersion`).
  readonly runtimeVersion: string | undefined;
  // Exact targets: ONLY these platforms (∩ `platform`), each at its runtime.
  // `update revert` passes the reverted updates' own platforms and runtimes.
  readonly targets: PlatformRuntimeVersions | undefined;
  // Called as each platform's directive is created (it is live from then on),
  // so a caller that has more steps can report it if a later one fails. Without
  // it, a rollback that stops half-way fails with a PartialCompletionError.
  readonly onCreated: ((created: RollbackCreated) => Effect.Effect<void>) | undefined;
}

/** A rollback directive that now exists on the server. */
export interface RollbackCreated {
  readonly platform: Platform;
  readonly updateId: string;
  readonly groupId: string;
}

export interface UpdateRollbackResult {
  readonly groupId: string;
  readonly branch: string;
  /** The latest of the results' own times, which can differ per platform. */
  readonly commitTime: string;
  readonly results: readonly RollbackResultItem[];
  /** Targets the branch had no update on: their directive changes nothing for devices elsewhere. */
  readonly warnings: readonly string[];
}

const createRollbackForPlatform = (
  params: CreateRollbackParams,
): Effect.Effect<RollbackResultItem, AuthRequiredError | UpdateRollbackError, ApiClientService> =>
  Effect.gen(function* () {
    const api = yield* apiClient;
    const update = yield* api.updates
      .create({
        payload: {
          // The name goes along for a server that does not know `branchId`.
          branch: params.branch,
          ...(params.branchId === undefined ? {} : { branchId: params.branchId }),
          // Same contract as publish: projectId decides the target, slug is only
          // a fallback for servers predating the field.
          projectId: params.projectId,
          slug: params.projectSlug,
          runtimeVersion: params.runtimeVersion,
          platform: params.platform,
          message: params.message,
          groupId: params.groupId,
          metadata: {},
          assets: [],
          isRollback: true,
          ...(params.directiveBody === undefined ? {} : { directiveBody: params.directiveBody }),
          ...(params.signature ? { signature: params.signature } : {}),
          ...(params.certificateChain ? { certificateChain: params.certificateChain } : {}),
        },
      })
      .pipe(
        noteIfInterrupted(`the ${params.platform} rollback of group ${params.groupId}`),
        Effect.mapError(
          wrapUnlessAuthError(
            (cause) =>
              new UpdateRollbackError({
                message: `Failed to create ${params.platform} rollback: ${formatCause(cause)}`,
              }),
          ),
        ),
      );

    return {
      platform: params.platform,
      updateId: update.id,
      runtimeVersion: params.runtimeVersion,
      commitTime: update.createdAt,
    } as const satisfies RollbackResultItem;
  });

const liveLines = (live: readonly RollbackCreated[]) => [
  "These rollback directives were already published (they are live):",
  ...live.map((entry) => `  ${entry.platform}: ${entry.updateId} (group ${entry.groupId})`),
];

/** Each directive is served as soon as it is created, so say which ones exist. */
const partialRollbackError = (params: {
  readonly branch: string;
  readonly environment: string;
  readonly live: readonly RollbackCreated[];
  readonly failed: RollbackTarget;
  readonly signed: boolean;
  readonly failure: unknown;
}): PartialCompletionError => {
  const { platform, runtimeVersion } = params.failed;
  const detail = [
    `Rolling back ${platform} failed.`,
    ...liveLines(params.live),
    `Finish ${platform} with: better-update update rollback --branch "${params.branch}" --platform ${platform} --runtime-version "${runtimeVersion}" --environment "${params.environment}"${params.signed ? " and the signing options of this run" : ""}`,
  ].join("\n");
  return new PartialCompletionError({
    message: `${formatCause(params.failure)}\n${detail}`,
    failure: params.failure,
    data: { published: params.live, failedPlatform: platform },
    detail,
  });
};

export const runUpdateRollback = (
  options: RunUpdateRollbackOptions,
): Effect.Effect<
  UpdateRollbackResult,
  | AuthRequiredError
  | ProjectNotLinkedError
  | BuildProfileError
  | EnvExportError
  | RuntimeVersionError
  | InteractiveProhibitedError
  | PartialCompletionError
  | UpdateRollbackError,
  | ApiClientService
  | CliRuntime
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | DeviceUnlockMemo
  | IdentityStore
  | PromptServices
  | OutputMode
> =>
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    const projectRoot = yield* runtime.cwd;
    const api = yield* apiClient;

    // Same resolver as publish/status (env > eas.json > Expo `extra`), so a
    // rollback can never target a different project than the publish it undoes.
    const projectId = yield* readProjectId;

    const environmentVars = yield* pullEnvVars(api, {
      projectId,
      environment: options.environment,
    });

    // Re-resolve with the env-var overlay so runtimeVersion / ios / android
    // sections (and slug) derived from process.env match what the corresponding
    // publish would have computed — otherwise rollback can target the wrong
    // runtime or publish under a stale slug.
    const config = yield* readExpoConfig(projectRoot, environmentVars);
    const projectSlug = yield* extractSlug(config);
    const { targets } = options;
    const platforms =
      targets === undefined
        ? resolveUpdatePlatforms(config, options.platform)
        : (["ios", "android"] as const).filter(
            (platform) =>
              targets[platform] !== undefined &&
              (options.platform === "all" || options.platform === platform),
          );
    if (platforms.length === 0) {
      return yield* new UpdateRollbackError({
        message:
          'No publishable platforms found in your Expo config. Add an "ios" or "android" section, or pass --platform explicitly.',
      });
    }
    // One --runtime-version across several platforms is only safe when they all
    // resolve that same runtime (under `nativeVersion` they never do).
    const overrideConflict =
      options.runtimeVersion === undefined || targets !== undefined
        ? undefined
        : runtimeOverrideConflict(
            yield* Effect.forEach(
              platforms,
              (platform) =>
                resolveConfigRuntimeVersion({
                  config,
                  platform,
                  projectRoot,
                  envVars: environmentVars,
                }).pipe(
                  Effect.map((runtimeVersion): string | undefined => runtimeVersion),
                  Effect.orElseSucceed(() => undefined),
                  Effect.map((runtimeVersion) => ({ platform, runtimeVersion })),
                ),
              { concurrency: 1 },
            ),
          );
    if (overrideConflict !== undefined) {
      return yield* new UpdateRollbackError({ message: overrideConflict });
    }

    const directive = yield* resolveRollbackDirective({ options, expoConfig: config, projectRoot });
    const groupId = randomUUID();
    const message = options.message ?? "Rollback to embedded via better-update CLI";

    // Per platform, before anything is created: `nativeVersion` resolves
    // `version(ios.buildNumber | android.versionCode)`, different per platform.
    const rollbackTargets = yield* Effect.forEach(
      platforms,
      (platform) =>
        Effect.gen(function* () {
          const runtimeVersion =
            targets?.[platform] ??
            options.runtimeVersion ??
            (yield* resolveConfigRuntimeVersion({
              config,
              platform,
              projectRoot,
              envVars: environmentVars,
            }));
          return { platform, runtimeVersion } satisfies RollbackTarget;
        }),
      { concurrency: 1 },
    );
    // Exact targets come from the branch's own updates; a configured one may not.
    const { branchId, warnings } =
      targets === undefined
        ? yield* confirmRollbackTargets({
            projectId,
            branch: options.branch,
            targets: rollbackTargets,
          })
        : { branchId: undefined, warnings: [] };

    const createOne =
      (onCreated: (created: RollbackCreated) => Effect.Effect<void>) =>
      ({ platform, runtimeVersion }: RollbackTarget) =>
        Effect.gen(function* () {
          const created = yield* createRollbackForPlatform({
            branch: options.branch,
            branchId: options.branchId ?? branchId,
            projectId,
            projectSlug,
            runtimeVersion,
            platform,
            message,
            groupId,
            directiveBody: directive?.directiveBody,
            signature: directive?.signature,
            certificateChain: directive?.certificateChain,
          });
          yield* onCreated({ platform, updateId: created.updateId, groupId });
          return created;
        });
    const results =
      options.onCreated === undefined
        ? yield* runInOrder({
            items: rollbackTargets,
            runOne: (target, markLive: (live: RollbackCreated) => Effect.Effect<void>) =>
              createOne(markLive)(target),
            onPartial: ({ live, failedItem, error }) =>
              partialRollbackError({
                branch: options.branch,
                environment: options.environment,
                live,
                failed: failedItem,
                signed: directive?.signature !== undefined,
                failure: error,
              }),
            describeLive: (live) => ["Rollback interrupted.", ...liveLines(live)].join("\n"),
          })
        : yield* Effect.forEach(rollbackTargets, createOne(options.onCreated), { concurrency: 1 });

    return {
      groupId,
      branch: options.branch,
      commitTime: results.reduce(
        (latest, item) => (item.commitTime > latest ? item.commitTime : latest),
        "",
      ),
      results,
      warnings,
    } as const satisfies UpdateRollbackResult;
  });
