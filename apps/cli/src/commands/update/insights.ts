import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { sumBy } from "es-toolkit";

import { printHuman, printHumanKeyValue, printHumanTable } from "../../lib/output";
import { periodFlag } from "../../lib/params";
import { readProjectId } from "../../lib/project-link";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { ANALYTICS_UNAVAILABLE_MESSAGE } from "../analytics/unavailable";
import { projectGroup } from "./helpers";

export const insightsCommand = Command.make(
  "insights",
  {
    groupId: Argument.String("groupId").pipe(Argument.withDescription("Update group ID")),
    period: periodFlag,
  },
  Effect.fn(
    function* (args) {
      const projectId = yield* readProjectId;
      const api = yield* apiClient;

      const inGroup = yield* projectGroup(api, projectId, args.groupId);
      const periodFilter = args.period ? { period: args.period } : {};
      const stats = yield* Effect.forEach(
        inGroup,
        (update) =>
          api.analytics
            .updates({
              query: { projectId, updateId: update.id, ...periodFilter },
            })
            .pipe(Effect.map((result) => ({ update, result }))),
        { concurrency: 4 },
      );

      const totalRequests = sumBy(stats, (stat) => stat.result.totalRequests);
      const totalDevices = sumBy(stats, (stat) => stat.result.uniqueDevices);
      const totalManifest = sumBy(stats, (stat) => stat.result.byResponseType.manifest);
      const totalDirective = sumBy(stats, (stat) => stat.result.byResponseType.directive);
      const totalNoUpdate = sumBy(stats, (stat) => stat.result.byResponseType.no_update);

      const unavailable = stats.some((stat) => stat.result.unavailable);

      if (unavailable) {
        yield* printHuman(ANALYTICS_UNAVAILABLE_MESSAGE);
      }
      yield* printHumanKeyValue([
        ["Group ID", args.groupId],
        ["Updates", String(inGroup.length)],
        ["Total Requests", String(totalRequests)],
        ["Unique Devices (sum)", String(totalDevices)],
        ["Manifest", String(totalManifest)],
        ["Directive", String(totalDirective)],
        ["No Update", String(totalNoUpdate)],
      ]);
      yield* printHumanTable(
        ["Update ID", "Platform", "Requests", "Devices", "Manifest", "Directive", "No Update"],
        stats.map(({ update, result }) => [
          update.id,
          update.platform,
          String(result.totalRequests),
          String(result.uniqueDevices),
          String(result.byResponseType.manifest),
          String(result.byResponseType.directive),
          String(result.byResponseType.no_update),
        ]),
      );
      return {
        groupId: args.groupId,
        updates: inGroup.length,
        totalRequests,
        totalDevices,
        byResponseType: {
          manifest: totalManifest,
          directive: totalDirective,
          no_update: totalNoUpdate,
        },
        unavailable,
        items: stats.map(({ update, result }) => ({
          updateId: update.id,
          platform: update.platform,
          totalRequests: result.totalRequests,
          uniqueDevices: result.uniqueDevices,
          byResponseType: result.byResponseType,
          unavailable: result.unavailable,
        })),
      };
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Show traffic and adoption stats for every update in a group"));
