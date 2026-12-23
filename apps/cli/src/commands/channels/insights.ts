import { Effect } from "effect";
import { Argument, Command } from "effect/cli";

import { periodFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { reportMetrics } from "../analytics/unavailable";

export const insightsCommand = Command.make(
  "insights",
  {
    name: Argument.String("name").pipe(Argument.withDescription("Channel name")),
    period: periodFlag,
  },
  Effect.fn(
    function* (args) {
      const projectId = yield* readProjectId;
      const api = yield* apiClient;

      const periodFilter = args.period ? { period: args.period } : {};
      const result = yield* api.analytics.channels({
        query: { projectId, channel: args.name, ...periodFilter },
      });

      return yield* reportMetrics(
        [
          ["Channel", result.channel],
          ["Total Requests", String(result.totalRequests)],
          ["Unique Devices", String(result.uniqueDevices)],
          ["Manifest", String(result.responseTypeDistribution.manifest)],
          ["Directive", String(result.responseTypeDistribution.directive)],
          ["No Update", String(result.responseTypeDistribution.no_update)],
        ],
        result.unavailable,
      );
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Show adoption + traffic stats for a channel"));
