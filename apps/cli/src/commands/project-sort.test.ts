import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { makeOutputModeLayer } from "../lib/output-mode";
import { ApiClientService } from "../services/api-client";
import { AuthStore } from "../services/auth-store";
import { CliRuntimeLive } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { robotCommand } from "./credentials/robot";
import { projectsCommand } from "./projects";

import type { ApiClient } from "../services/api-client";

/** The `sort` values of the project lists that `run` asks the server for. */
const sortsSent = <Req>(run: Effect.Effect<void, unknown, Req>) =>
  Effect.gen(function* () {
    const sorts: unknown[] = [];
    const api = {
      projects: {
        list: ({ query }: { readonly query: { readonly sort?: string } }) =>
          Effect.sync(() => {
            sorts.push(query.sort);
            return { items: [], page: 1, limit: 50, total: 0 };
          }),
      },
      "robot-accounts": { list: () => Effect.succeed({ items: [] }) },
    } as unknown as ApiClient;
    const services = Layer.mergeAll(
      NodeServices.layer,
      CliRuntimeLive,
      FetchHttpClient.layer,
      makeInteractiveModeLayer(false),
      makeOutputModeLayer(false),
      Layer.succeed(ApiClientService, {
        get: Effect.succeed(api),
      } as unknown as typeof ApiClientService.Service),
      Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
      Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
    );
    yield* (
      // Other subcommands need more services; `list` reaches none of them.
      (run as Effect.Effect<void, unknown, Layer.Success<typeof services>>).pipe(
        Effect.provide(services),
      )
    );
    return sorts;
  });

const runProjects = Command.runWith(projectsCommand, { version: "0.0.0" });
const runRobot = Command.runWith(robotCommand, { version: "0.0.0" });

describe("order of the project list", () => {
  // The server sorts a bare column ascending, which would list idle projects first.
  it.effect("asks for the most recently active projects first", () =>
    Effect.gen(function* () {
      expect(yield* sortsSent(runProjects(["list"]))).toStrictEqual(["-lastActivityAt"]);
      expect(yield* sortsSent(runRobot(["list"]))).toStrictEqual(["-lastActivityAt"]);
    }),
  );

  it.effect("sorts by name on --sort name", () =>
    Effect.gen(function* () {
      expect(yield* sortsSent(runProjects(["list", "--sort", "name"]))).toStrictEqual(["name"]);
    }),
  );
});
