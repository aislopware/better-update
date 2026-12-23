import process from "node:process";

import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestConsole } from "effect/testing";

import { ApiClientService } from "../services/api-client";
import { AuthStore } from "../services/auth-store";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { makeOutputModeLayer } from "./output-mode";

import type { ApiClient } from "../services/api-client";
import type { CommandServices } from "./run-command";

/** The project the stubbed command is linked to. */
export const LINKED_PROJECT = "project-1";

/** A page-numbered list endpoint over `all`, served with the limit it is asked for. */
export const pagedList =
  <Item>(all: readonly Item[]) =>
  ({ query }: { readonly query: { readonly page?: number; readonly limit: number } }) => {
    const { page = 1, limit } = query;
    return Effect.succeed({
      items: all.slice((page - 1) * limit, page * limit),
      total: all.length,
      page,
      limit,
    });
  };

export interface StubOptions {
  /** Only the endpoints the command may call; another one crashes the test. */
  readonly api: ApiClient;
  readonly json?: boolean;
  /** `false` runs in a directory with no linked project. */
  readonly linked?: boolean;
  /** What `GET /api/config` answers. */
  readonly serverConfig?: Readonly<Record<string, unknown>>;
}

/**
 * Run a leaf command the way the CLI does, over a stubbed API and with prompts
 * off. A usage error fails the effect; every other failure is in `exitCode`
 * and `stderr` (the envelope in `stdout` with `json`).
 */
export const runStubbedCommand = <Name extends string, Input, ContextInput, Err>(
  command: Command.Command<Name, Input, ContextInput, Err, CommandServices | ApiClientService>,
  args: readonly string[],
  options: StubOptions,
) =>
  Effect.gen(function* () {
    const exits: number[] = [];
    const { linked = true } = options;
    const services = Layer.mergeAll(
      NodeServices.layer,
      makeInteractiveModeLayer(false),
      makeOutputModeLayer(options.json ?? false),
      Layer.mock(CliRuntime, {
        argv: [],
        platform: process.platform,
        cwd: Effect.succeed("/nonexistent"),
        getEnv: (name: string) =>
          Effect.succeed(
            linked && name === "BETTER_UPDATE_PROJECT_ID" ? LINKED_PROJECT : undefined,
          ),
        setExitCode: (code: number) =>
          Effect.sync(() => {
            exits.push(code);
          }),
      }),
      Layer.mock(ApiClientService, { get: Effect.succeed(options.api) }),
      Layer.mock(AuthStore, {}),
      Layer.mock(ConfigStore, { getBaseUrl: Effect.succeed("https://api.example.com") }),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(request, Response.json(options.serverConfig ?? {})),
          ),
        ),
      ),
    );
    yield* Command.runWith(command, { version: "0.0.0" })(args).pipe(Effect.provide(services));
    return {
      exitCode: exits.at(-1) ?? 0,
      stdout: (yield* TestConsole.logLines).join("\n"),
      stderr: (yield* TestConsole.errorLines).join("\n"),
    };
  });
