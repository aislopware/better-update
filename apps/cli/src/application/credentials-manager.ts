import { Console, Effect } from "effect";

import { readAppMetaOptional, readProjectId } from "../lib/project-link";
import { promptSelect, requireInteractive } from "../lib/prompts";
import { apiClient } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { androidMenu } from "./credentials-manager-android";
import { iosMenu } from "./credentials-manager-ios";
import { macosMenu } from "./credentials-manager-macos";
import { announce, BACK, EXIT, safePrompt } from "./credentials-manager-shared";

import type { MenuEffect, WizardContext } from "./credentials-manager-shared";

const mainMenu = (ctx: WizardContext): MenuEffect =>
  Effect.gen(function* () {
    yield* announce("Main");
    const choice = yield* safePrompt(
      promptSelect<string>("Pick a platform", [
        { value: "ios", label: "iOS" },
        { value: "android", label: "Android" },
        { value: "macos", label: "macOS" },
        { value: EXIT, label: "Exit" },
      ]),
    );
    if (choice === EXIT || choice === BACK) {
      return;
    }
    if (choice === "ios") {
      yield* iosMenu(ctx);
    } else if (choice === "android") {
      yield* androidMenu(ctx);
    } else if (choice === "macos") {
      yield* macosMenu(ctx);
    }
    yield* mainMenu(ctx);
  });

export const runCredentialsManager = Effect.gen(function* () {
  yield* requireInteractive(
    "The credentials manager",
    "Use the `better-update credentials` subcommands instead, such as `list`, `upload`, `generate` or `configure`, or run it from a terminal.",
  );
  const api = yield* apiClient;
  const runtime = yield* CliRuntime;
  const cwd = yield* runtime.cwd;

  const projectId = yield* readProjectId;
  const iosMeta = yield* readAppMetaOptional(cwd, "ios");
  const androidMeta = yield* readAppMetaOptional(cwd, "android");

  const ctx: WizardContext = {
    api,
    projectId,
    iosBundleId: iosMeta.bundleId,
    androidPackage: androidMeta.androidPackage,
  };

  yield* Console.log("better-update credentials manager");
  yield* Console.log(`Project: ${projectId}`);

  yield* mainMenu(ctx);

  yield* Console.log("Bye.");
});
