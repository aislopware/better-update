import { DeviceClass } from "@better-update/api";
import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { printHumanTable } from "../../lib/output";
import { optionalFlag, positiveIntFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";

const enabledParam = (enabled: boolean): "true" | "false" => (enabled ? "true" : "false");

export const listDevicesCommand = Command.make(
  "list",
  {
    "device-class": Flag.Literals("device-class", DeviceClass.literals).pipe(
      Flag.withDescription("Filter by device class"),
      optionalFlag,
    ),
    "apple-team-id": Flag.String("apple-team-id").pipe(
      Flag.withDescription("Filter by internal team Id (UUID), not the Apple Team Identifier"),
      optionalFlag,
    ),
    query: Flag.String("query").pipe(
      Flag.withDescription("Search devices by name or identifier"),
      optionalFlag,
    ),
    enabled: Flag.Boolean("enabled").pipe(
      Flag.withDescription("Only enabled devices (--no-enabled: only disabled)"),
      optionalFlag,
    ),
    page: positiveIntFlag("page", { description: "Page number", defaultValue: 1 }),
    limit: positiveIntFlag("limit", {
      description: "Items per page, at most 100",
      defaultValue: 20,
    }),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const { page, limit, enabled } = args;
      const result = yield* api.devices.list({
        query: {
          page,
          limit,
          ...compact({
            deviceClass: args["device-class"] ? [args["device-class"]] : undefined,
            appleTeamId: args["apple-team-id"] ? [args["apple-team-id"]] : undefined,
            query: args.query,
            enabled: enabled === undefined ? undefined : enabledParam(enabled),
          }),
        },
      });
      // A server older than the `enabled` parameter ignores it and sends both kinds.
      const items =
        enabled === undefined
          ? result.items
          : result.items.filter((device) => device.enabled === enabled);
      yield* printHumanTable(
        ["ID", "Name", "Class", "UDID", "Team", "Synced", "Enabled"],
        items.map((device) => [
          device.id,
          device.name,
          device.deviceClass,
          device.identifier,
          device.appleTeamId ?? "—",
          device.appleDevicePortalId === null ? "no" : "yes",
          device.enabled ? "yes" : "no",
        ]),
      );
      return { items, total: result.total, page: result.page, limit: result.limit };
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("List registered Apple devices"));
