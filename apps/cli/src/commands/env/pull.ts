import path from "node:path";

import { formatDotenvValue } from "@better-update/dotenv";
import { FileSystem, Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { exportDecryptedEnvVars } from "../../lib/env-exporter";
import { EnvExportError, InvalidArgumentError } from "../../lib/exit-codes";
import { InteractiveMode } from "../../lib/interactive-mode";
import { printHuman } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { namesOpenDescriptor, writePrivateFile } from "../../lib/private-file";
import { overlayProfileEnvItems, readOptionalProfile } from "../../lib/profile-env";
import { readProjectId } from "../../lib/project-link";
import { promptConfirm } from "../../lib/prompts";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { CliRuntime } from "../../services/cli-runtime";
import { parseEnvironmentScopeArg } from "./helpers";

import type { OutputMode } from "../../lib/output-mode";

const DEFAULT_PATH = ".env.local";

const escapeShellSingleQuoted = (value: string): string => value.replaceAll("'", String.raw`'\''`);

/**
 * The dotenv file's text. Fails naming the variables that no quote style can hold, as a
 * wrong value in the file would go unnoticed.
 */
const formatDotenvFile = (
  items: readonly { readonly key: string; readonly value: string }[],
): Effect.Effect<string, EnvExportError> =>
  Effect.gen(function* () {
    const lines = items.map(({ key, value }) => ({ key, formatted: formatDotenvValue(value) }));
    const unwritable = lines.filter((line) => line.formatted === undefined).map((line) => line.key);
    if (unwritable.length > 0) {
      return yield* new EnvExportError({
        message:
          `A dotenv file cannot hold the value of ${unwritable.join(", ")}: it mixes quotes, ` +
          "backslashes or carriage returns that no quote style can carry, or needs quotes " +
          "and ends in a backslash. " +
          "Use `env pull --stdout` or `env exec` instead.",
      });
    }
    return `${lines.map((line) => `${line.key}=${String(line.formatted)}`).join("\n")}\n`;
  });

const printStdout = (
  items: readonly { readonly key: string; readonly value: string }[],
): Effect.Effect<void, never, OutputMode> =>
  Effect.forEach(
    items,
    (item) => printHuman(`export ${item.key}='${escapeShellSingleQuoted(item.value)}'`),
    { discard: true },
  );

const writeDotenvFile = (params: {
  readonly targetPath: string;
  readonly items: readonly { readonly key: string; readonly value: string }[];
  readonly force: boolean;
}) =>
  Effect.gen(function* () {
    const body = yield* formatDotenvFile(params.items);
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* fs.exists(params.targetPath).pipe(Effect.orElseSucceed(() => false));
    if (exists && !params.force) {
      const mode = yield* InteractiveMode;
      if (!mode.allow) {
        return yield* new InvalidArgumentError({
          message: `${params.targetPath} already exists. Pass --force to overwrite, or --stdout to print instead.`,
        });
      }
      const ok = yield* promptConfirm(`Overwrite ${params.targetPath}?`, {
        initialValue: false,
      });
      if (!ok) {
        yield* printHuman("Aborted.");
        return false;
      }
    }
    yield* writePrivateFile(params.targetPath, body);
    // On Linux a line on stdout would overwrite the start of what `/dev/stdout` just got.
    if (!namesOpenDescriptor(params.targetPath)) {
      yield* printHuman(`Wrote ${String(params.items.length)} env vars to ${params.targetPath}`);
    }
    return true;
  });

export const pullCommand = Command.make(
  "pull",
  {
    environment: Flag.String("environment").pipe(
      Flag.withDescription(
        "Target environment (development, preview, production; defaults to --profile's environment (resolved like EAS when it sets none), else production)",
      ),
      optionalFlag,
    ),
    profile: Flag.String("profile").pipe(
      Flag.withDescription(
        "eas.json build profile: its environment picks the scope and its env block overlays the pulled set (profile wins on collision) — same merge as `build`",
      ),
      optionalFlag,
    ),
    path: Flag.String("path").pipe(
      Flag.withDescription(`Output file path (default: ${DEFAULT_PATH})`),
      optionalFlag,
    ),
    stdout: Flag.Boolean("stdout").pipe(
      Flag.withDescription("Print `export KEY='value'` lines to stdout instead of writing a file"),
      Flag.withDefault(false),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Overwrite the target file without prompting"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(
    function* (args) {
      const runtime = yield* CliRuntime;
      const cwd = yield* runtime.cwd;
      const profile = yield* readOptionalProfile(cwd, args.profile);
      const environment = yield* parseEnvironmentScopeArg(args.environment, profile);
      const projectId = yield* readProjectId;
      const api = yield* apiClient;

      // Fetches sealed envelopes and decrypts them locally (unlocks the vault),
      // then overlays the profile's eas.json env block (profile wins).
      const items = overlayProfileEnvItems(
        yield* exportDecryptedEnvVars(api, projectId, environment),
        profile,
      );

      if (args.stdout) {
        yield* printStdout(items);
        return { environment, target: "stdout", count: items.length, written: true };
      }
      const targetPath = path.resolve(cwd, args.path ?? DEFAULT_PATH);
      const written = yield* writeDotenvFile({
        targetPath,
        items,
        force: args.force,
      });
      return { environment, target: targetPath, count: items.length, written };
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    `Write env vars to a dotenv file (default: ${DEFAULT_PATH}) — or pipe to stdout with --stdout`,
  ),
);
