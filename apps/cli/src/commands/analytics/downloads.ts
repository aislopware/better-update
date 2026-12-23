import { Effect } from "effect";
import { Command } from "effect/cli";

import { periodFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { reportMetrics } from "./unavailable";

/** "62%", or "—" when nothing was eligible to be patched. */
const patchRate = (patched: number, eligible: number): string =>
  eligible === 0 ? "—" : `${Math.round((patched / eligible) * 100)}%`;

export const downloadsCommand = Command.make(
  "downloads",
  {
    period: periodFlag,
  },
  Effect.fn(
    function* (args) {
      const projectId = yield* readProjectId;
      const api = yield* apiClient;

      const periodFilter = args.period ? { period: args.period } : {};

      const result = yield* api.analytics.downloads({
        query: { projectId, ...periodFilter },
      });

      return yield* reportMetrics(
        [
          ["Downloads", String(result.downloads)],
          ["Patch", String(result.patchDownloads)],
          ["Full Bundle", String(result.fullDownloads)],
          ["Not Found", String(result.notFound)],
          ["Bytes Served", String(result.bytesServed)],
          ["Patch Rate", patchRate(result.patchDownloads, result.patchEligibleRequests)],
        ],
        result.unavailable,
      );
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Bundle downloads: patch vs full, bytes served"));
