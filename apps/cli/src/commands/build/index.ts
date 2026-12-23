import { compact } from "@better-update/type-guards";
import { Command, Flag } from "effect/cli";

import { runBuildWorkflow } from "../../application/build-workflow";
import { runBuildWorkflowAll } from "../../application/build-workflow-all";
import { runDesktopBuildWorkflow } from "../../application/desktop-build-workflow";
import { runMacosBuildWorkflow } from "../../application/macos-build-workflow";
import { optionalFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { configureBuildCommand } from "./configure";

export const buildCommand = Command.make(
  "build",
  {
    platform: Flag.Literals("platform", [
      "ios",
      "android",
      "macos",
      "windows",
      "linux",
      "all",
    ]).pipe(
      Flag.withDescription(
        'Target platform; "all" builds ios and android in parallel; "macos" builds a Developer ID app from the profile\'s macos section; "windows" / "linux" run the profile\'s custom command and upload every installer or package it makes (auto-detected from app.json when omitted)',
      ),
      optionalFlag,
    ),
    profile: Flag.String("profile").pipe(
      Flag.withDescription("Build profile name"),
      Flag.withDefault("production"),
    ),
    message: Flag.String("message").pipe(
      Flag.withDescription("Optional build message"),
      optionalFlag,
    ),
    upload: Flag.Boolean("upload").pipe(
      Flag.withDescription(
        "Upload the built artifact to better-update (--no-upload: Skip upload (use --no-upload))",
      ),
      Flag.withDefault(true),
    ),
    output: Flag.String("output").pipe(
      Flag.withDescription("Copy the built artifact to this path after completing the build"),
      optionalFlag,
    ),
    "raw-output": Flag.Boolean("raw-output").pipe(
      Flag.withDescription("Stream raw Gradle/Xcode output"),
      Flag.withDefault(false),
    ),
    "clear-cache": Flag.Boolean("clear-cache").pipe(
      Flag.withDescription(
        "Build without cached state: clear Metro's cache and skip Gradle's build cache for this run",
      ),
      Flag.withDefault(false),
    ),
    doctor: Flag.Boolean("doctor").pipe(
      Flag.withDescription(
        "Run the warning-only expo-doctor check before an Expo build (--no-doctor skips it; so does BETTER_UPDATE_BUILD_DISABLE_EXPO_DOCTOR_STEP=1)",
      ),
      Flag.withDefault(true),
    ),
    "freeze-credentials": Flag.Boolean("freeze-credentials").pipe(
      Flag.withDescription("Fail fast if credentials missing instead of prompting (for CI)"),
      Flag.withDefault(false),
    ),
    "allow-dirty": Flag.Boolean("allow-dirty").pipe(
      Flag.withDescription("Proceed even with uncommitted changes, or when git cannot tell"),
      Flag.withDefault(false),
    ),
    "auto-submit": Flag.Boolean("auto-submit").pipe(
      Flag.withDescription(
        "After upload, submit the build using eas.json submit profile of the same name",
      ),
      Flag.withAlias("s"),
      Flag.withDefault(false),
    ),
    "auto-submit-with-profile": Flag.String("auto-submit-with-profile").pipe(
      Flag.withDescription("After upload, submit the build using a specific submit profile"),
      optionalFlag,
    ),
    "what-to-test": Flag.String("what-to-test").pipe(
      Flag.withDescription("iOS-only TestFlight changelog when auto-submitting"),
      optionalFlag,
    ),
  },
  (args) => {
    const options = {
      profileName: args.profile,
      message: args.message,
      noUpload: !args.upload,
      rawOutput: args["raw-output"],
      clearCache: args["clear-cache"],
      doctor: args.doctor,
      freezeCredentials: args["freeze-credentials"],
      allowDirty: args["allow-dirty"],
      ...compact({
        output: args.output,
        autoSubmit: args["auto-submit-with-profile"] === undefined ? args["auto-submit"] : true,
        autoSubmitProfile: args["auto-submit-with-profile"],
        whatToTest: args["what-to-test"],
      }),
    };
    if (args.platform === "macos") {
      return runMacosBuildWorkflow(options).pipe(runCommand());
    }
    if (args.platform === "windows" || args.platform === "linux") {
      return runDesktopBuildWorkflow({ ...options, platform: args.platform }).pipe(runCommand());
    }
    return args.platform === "all"
      ? runBuildWorkflowAll(options).pipe(runCommand())
      : runBuildWorkflow({ ...options, platform: args.platform }).pipe(runCommand());
  },
).pipe(
  Command.withDescription("Build the app locally and optionally upload"),
  Command.withSubcommands([configureBuildCommand]),
);
