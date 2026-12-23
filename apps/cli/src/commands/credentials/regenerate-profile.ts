import { Effect, Result } from "effect";
import { Command, Flag } from "effect/cli";

import {
  makeAscBindingMemo,
  regenerateProvisioningProfile,
} from "../../application/credentials-interactive-profile";
import { isAuthError } from "../../lib/auth-errors";
import { describeFailure } from "../../lib/describe-failure";
import {
  AppleAuthError,
  CredentialValidationError,
  MissingCredentialsError,
  PartialCompletionError,
} from "../../lib/exit-codes";
import { printHuman, printHumanKeyValue } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { readAppMetaOptional, readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { printWarn } from "../../lib/warning-style";
import { apiClient } from "../../services/api-client";
import { CliRuntime } from "../../services/cli-runtime";

import type { AscBindingMemo } from "../../application/credentials-interactive-profile";
import type { IosDistribution } from "../../lib/build-profile";
import type { ApiClient } from "../../services/api-client";

const distributionTypeToDistribution = (value: string): IosDistribution => {
  switch (value) {
    case "AD_HOC": {
      return "ad-hoc";
    }
    case "DEVELOPMENT": {
      return "development";
    }
    case "ENTERPRISE": {
      return "enterprise";
    }
    default: {
      return "app-store";
    }
  }
};

const regenerateOne = (
  api: ApiClient,
  projectId: string,
  bundleIdentifier: string,
  distribution: IosDistribution,
  memo?: AscBindingMemo,
) =>
  Effect.gen(function* () {
    const created = yield* regenerateProvisioningProfile(
      api,
      {
        projectId,
        bundleIdentifier,
        distribution,
      },
      { memo },
    );
    yield* printHumanKeyValue([
      ["Bundle", bundleIdentifier],
      ["Distribution", distribution],
      ["Profile ID", created.id],
      ["Profile name", created.profileName ?? "-"],
      ["Valid until", created.validUntil ?? "-"],
    ]);
    return { bundleIdentifier, distribution, profile: created };
  });

type Regenerated = Effect.Success<ReturnType<typeof regenerateOne>>;

interface FailedBundle {
  readonly bundleIdentifier: string;
  readonly distribution: IosDistribution;
  readonly error: unknown;
}

/** A refused login fails every other bundle too, after asking for it again each time. */
const isRefusedLogin = (error: unknown) => isAuthError(error) || error instanceof AppleAuthError;

const regenerationFailure = (
  total: number,
  regenerated: readonly Regenerated[],
  failed: readonly FailedBundle[],
) => {
  const error = (failed.find((entry) => isRefusedLogin(entry.error)) ?? failed[0])?.error;
  // Left as it is, `runCommand` logs in and runs the command again.
  if (regenerated.length === 0 && isAuthError(error)) {
    return error;
  }
  const summary = `Regenerated ${String(regenerated.length)} of ${String(total)} provisioning profile(s).`;
  const names = failed.map((entry) => `${entry.bundleIdentifier} (${entry.distribution})`);
  return new PartialCompletionError({
    message: summary,
    failure: error,
    data: {
      regenerated,
      failed: failed.map((entry) => ({
        bundleIdentifier: entry.bundleIdentifier,
        distribution: entry.distribution,
        message: describeFailure(entry.error),
      })),
    },
    detail: `${summary} Failed: ${names.join(", ")}.`,
  });
};

const regenerateAllForProject = (api: ApiClient, projectId: string) =>
  Effect.gen(function* () {
    const configs = yield* api.iosBundleConfigurations.list({ params: { projectId } });
    if (configs.items.length === 0) {
      return yield* new MissingCredentialsError({
        message: "No iOS bundle configurations found for this project.",
        hint: "Run `better-update credentials configure --platform ios` to create one first.",
      });
    }
    yield* printHuman(
      `Regenerating ${String(configs.items.length)} provisioning profile(s) for this project...`,
    );
    // One memo for the whole loop: the ASC-key-binding answers are per-team, so
    // ask once and apply to every configuration on that team instead of
    // re-prompting per bundle.
    const memo = yield* makeAscBindingMemo;
    const regenerated: Regenerated[] = [];
    const failed: FailedBundle[] = [];
    for (const config of configs.items) {
      const distribution = distributionTypeToDistribution(config.distributionType);
      yield* printHuman("");
      const { bundleIdentifier } = config;
      const outcome = yield* Effect.result(
        regenerateOne(api, projectId, bundleIdentifier, distribution, memo),
      );
      if (Result.isSuccess(outcome)) {
        regenerated.push(outcome.success);
      } else {
        const error = outcome.failure;
        failed.push({ bundleIdentifier, distribution, error });
        yield* printWarn(`${bundleIdentifier} (${distribution}): ${describeFailure(error)}`);
        if (isRefusedLogin(error)) {
          break;
        }
      }
    }
    if (failed.length > 0) {
      return yield* Effect.fail(regenerationFailure(configs.items.length, regenerated, failed));
    }
    return { regenerated };
  });

export const regenerateProfileCommand = Command.make(
  "regenerate-profile",
  {
    bundle: Flag.String("bundle").pipe(
      Flag.withDescription("iOS bundle identifier (defaults to app.json)"),
      optionalFlag,
    ),
    distribution: Flag.Literals("distribution", [
      "ad-hoc",
      "app-store",
      "development",
      "enterprise",
    ]).pipe(
      Flag.withDescription("Distribution type of the bundle configuration"),
      Flag.withDefault("ad-hoc"),
    ),
    all: Flag.Boolean("all").pipe(
      Flag.withDescription(
        "Regenerate profiles for every iOS bundle configuration on this project",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const runtime = yield* CliRuntime;
      const projectRoot = yield* runtime.cwd;
      const projectId = yield* readProjectId;

      if (args.all) {
        return yield* regenerateAllForProject(api, projectId);
      }

      const iosMeta = yield* readAppMetaOptional(projectRoot, "ios");
      const bundleIdentifier = args.bundle ?? iosMeta.bundleId;
      if (bundleIdentifier === undefined || bundleIdentifier.length === 0) {
        return yield* new CredentialValidationError({
          message:
            "Missing --bundle and no ios.bundleIdentifier available (pass --bundle for a non-Expo project).",
        });
      }

      const one = yield* regenerateOne(api, projectId, bundleIdentifier, args.distribution);
      return { regenerated: [one] };
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Re-issue an iOS provisioning profile via the App Store Connect API (after device roster changes or expiry)",
  ),
);
