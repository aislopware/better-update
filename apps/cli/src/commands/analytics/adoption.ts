import { Effect } from "effect";
import { Command } from "effect/cli";

import { periodFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { reportTable } from "./unavailable";

export const adoptionCommand = Command.make(
  "adoption",
  {
    period: periodFlag,
  },
  Effect.fn(
    function* (args) {
      const projectId = yield* readProjectId;
      const api = yield* apiClient;

      const periodFilter = args.period ? { period: args.period } : {};

      const result = yield* api.analytics.adoption({
        query: { projectId, ...periodFilter },
      });

      return yield* reportTable({
        headers: ["Update ID", "Devices", "First Seen", "Last Seen"],
        rows: result.updates.map((update) => [
          update.updateId,
          String(update.devices),
          update.firstSeen,
          update.lastSeen,
        ]),
        whenEmpty: "No adoption data found.",
        unavailable: result.unavailable,
      });
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Show update adoption across devices"));
