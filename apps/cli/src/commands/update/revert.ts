import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { readConfigRuntimeVersions } from "../../application/config-runtime-versions";
import { runUpdateRollback } from "../../application/update-rollback";
import { drainPages } from "../../lib/drain-cursor";
import { printHuman, printHumanTable } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { promptSelect, promptText } from "../../lib/prompts";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { resolveNamedResourceId, UpdateCommandError } from "./helpers";
import { revertBranchToPublished, revertGroup } from "./revert-plan";

import type { RollbackCreated } from "../../application/update-rollback";
import type { PlatformRuntimeVersions } from "../../lib/revert-target";
import type { ApiClient } from "../../services/api-client";

type RevertChoice = "published" | "embedded";

const promptBranchName = (api: ApiClient, projectId: string) =>
  Effect.gen(function* () {
    const branches = yield* drainPages((page) =>
      api.branches.list({ query: { projectId, limit: 100, page } }),
    );
    if (branches.length === 0) {
      return yield* new UpdateCommandError({
        message: "No branches found in this project.",
      });
    }
    return yield* promptSelect<string>(
      "Which branch to revert?",
      branches.map((branch) => ({ value: branch.name, label: branch.name })),
    );
  });

const resolveBranchId = (api: ApiClient, projectId: string, branchName: string) =>
  Effect.gen(function* () {
    const branches = yield* drainPages((page) =>
      api.branches.list({ query: { projectId, limit: 100, page } }),
    );
    return yield* resolveNamedResourceId({ items: branches, kind: "Branch", name: branchName });
  });

const revertToEmbedded = (options: {
  readonly branchName: string;
  readonly platform: "ios" | "android" | "all";
  readonly environment: string;
  readonly message: string | undefined;
  readonly runtimeVersion: string | undefined;
  readonly targets: PlatformRuntimeVersions | undefined;
  readonly onCreated: ((created: RollbackCreated) => Effect.Effect<void>) | undefined;
}) =>
  Effect.gen(function* () {
    const result = yield* runUpdateRollback({
      branch: options.branchName,
      platform: options.platform,
      environment: options.environment,
      message: options.message,
      commitTime: undefined,
      directiveBodyFile: undefined,
      signatureFile: undefined,
      certificateChainFile: undefined,
      privateKeyPath: undefined,
      runtimeVersion: options.runtimeVersion,
      targets: options.targets,
      onCreated: options.onCreated,
    });
    yield* printHuman(
      `Created rollback group ${result.groupId} on branch "${result.branch}" at ${result.commitTime}.`,
    );
    yield* printHuman("");
    yield* printHumanTable(
      ["Platform", "Update ID", "Runtime Version"],
      result.results.map((entry) => [entry.platform, entry.updateId, entry.runtimeVersion]),
    );
    return { type: "embedded" as const, ...result };
  });

/** The rollback-to-embedded step of a published revert: exact platforms and runtimes. */
const embeddedStep =
  (platform: "ios" | "android" | "all", environment: string) =>
  (options: {
    readonly branchName: string;
    readonly targets: PlatformRuntimeVersions;
    readonly message: string;
    readonly onCreated: (created: RollbackCreated) => Effect.Effect<void>;
  }) =>
    revertToEmbedded({ ...options, platform, environment, runtimeVersion: undefined });

const isRevertChoice = (value: string): value is RevertChoice =>
  value === "published" || value === "embedded";

export const revertCommand = Command.make(
  "revert",
  {
    branch: Flag.String("branch").pipe(Flag.withDescription("Branch to revert"), optionalFlag),
    group: Flag.String("group").pipe(
      Flag.withDescription(
        "Update group ID to revert (non-interactive; each of its updates must be the latest for its platform + runtime version on the branch)",
      ),
      optionalFlag,
    ),
    platform: Flag.Literals("platform", ["ios", "android", "all"]).pipe(
      Flag.withDescription("Platform(s) to revert"),
      Flag.withDefault("all"),
    ),
    type: Flag.Literals("type", ["published", "embedded"]).pipe(
      Flag.withDescription("Pick revert target (skips the interactive router)"),
      optionalFlag,
    ),
    message: Flag.String("message").pipe(
      Flag.withDescription("Optional update message"),
      optionalFlag,
    ),
    "runtime-version": Flag.String("runtime-version").pipe(
      Flag.withDescription(
        "Runtime version whose latest update to revert (default: the newest group's own runtime per platform; required when the branch carries several runtime versions and the app config does not confirm the newest)",
      ),
      optionalFlag,
    ),
    environment: Flag.String("environment").pipe(
      Flag.withDescription(
        "Env vars scope used to evaluate the app config (runtime check, embedded rollback)",
      ),
      Flag.withDefault("production"),
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const projectId = yield* readProjectId;
      const runtimeVersion = args["runtime-version"];
      if (args.group !== undefined && args.group.length > 0) {
        if (
          (args.branch !== undefined && args.branch.length > 0) ||
          args.type !== undefined ||
          runtimeVersion !== undefined
        ) {
          return yield* new UpdateCommandError({
            message:
              "--group cannot be combined with --branch, --type or --runtime-version; the branch, runtime version and revert target are derived from the group.",
          });
        }
        return yield* revertGroup({
          api,
          projectId,
          groupId: args.group,
          platform: args.platform,
          message: args.message,
          rollbackToEmbedded: embeddedStep(args.platform, args.environment),
        });
      }
      const branchName =
        args.branch !== undefined && args.branch.length > 0
          ? args.branch
          : yield* promptBranchName(api, projectId);
      const rawChoice =
        args.type ??
        (yield* promptSelect<string>("Which type of update would you like to revert to?", [
          { value: "published", label: "Published Update (republish the previous group)" },
          {
            value: "embedded",
            label: "Embedded Update (publish rollback-to-embedded directive)",
          },
        ]));
      if (!isRevertChoice(rawChoice)) {
        return yield* new UpdateCommandError({
          message: `Invalid --type "${rawChoice}".`,
        });
      }
      const message =
        args.message ??
        (yield* promptText("Update message (optional, press enter to skip)", {
          defaultValue: "",
        }).pipe(Effect.orElseSucceed(() => "")));
      const messageOrUndefined = message.length === 0 ? undefined : message;
      if (rawChoice === "embedded") {
        return yield* revertToEmbedded({
          branchName,
          platform: args.platform,
          environment: args.environment,
          message: messageOrUndefined,
          runtimeVersion,
          targets: undefined,
          onCreated: undefined,
        });
      }
      return yield* revertBranchToPublished({
        api,
        projectId,
        branchId: yield* resolveBranchId(api, projectId, branchName),
        branchName,
        platform: args.platform,
        runtimeVersion,
        configRuntime: readConfigRuntimeVersions({
          platform: args.platform,
          environment: args.environment,
        }),
        message: messageOrUndefined,
        rollbackToEmbedded: embeddedStep(args.platform, args.environment),
      });
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Revert the most recent update on a branch, per platform and runtime version — either by republishing the update before it on the same runtime or by publishing a rollback-to-embedded directive",
  ),
);
