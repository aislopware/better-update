import { Effect } from "effect";
import { Command } from "effect/cli";

import { periodFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { reportTable } from "./unavailable";

export const platformsCommand = Command.make(
  "platforms",
  {
    period: periodFlag,
  },
  Effect.fn(
    function* (args) {
      const projectId = yield* readProjectId;
      const api = yield* apiClient;

      const periodFilter = args.period ? { period: args.period } : {};

      const result = yield* api.analytics.platforms({
        query: { projectId, ...periodFilter },
      });

      return yield* reportTable({
        headers: ["Platform", "Requests", "Devices"],
        rows: result.platforms.map((platform) => [
          platform.platform,
          String(platform.requests),
          String(platform.devices),
        ]),
        whenEmpty: "No platform data found.",
        unavailable: result.unavailable,
      });
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Stats by platform"));
