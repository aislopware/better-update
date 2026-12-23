import { AuditLogResourceType, csvList } from "@better-update/api";
import { compact } from "@better-update/type-guards";
import { Effect, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import { collectCursor } from "../../lib/drain-cursor";
import { InvalidArgumentError } from "../../lib/exit-codes";
import { printHuman, printList } from "../../lib/output";
import { optionalFlag, positiveIntFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";

const parseResourceTypes = (raw: string) =>
  Schema.decodeUnknownEffect(csvList(AuditLogResourceType))(raw).pipe(
    Effect.mapError(
      () =>
        new InvalidArgumentError({
          message: `--resource-type must be a comma-separated list of resource types, got "${raw}".`,
        }),
    ),
  );

export const listCommand = Command.make(
  "list",
  {
    "resource-type": Flag.String("resource-type").pipe(
      Flag.withDescription("Filter by resource type (comma-separated for multiple)"),
      optionalFlag,
    ),
    from: Flag.String("from").pipe(
      Flag.withDescription(
        "Lower bound: an ISO 8601 date or datetime, UTC unless it has an offset",
      ),
      optionalFlag,
    ),
    to: Flag.String("to").pipe(
      Flag.withDescription(
        "Upper bound: an ISO 8601 date or datetime, UTC unless it has an offset",
      ),
      optionalFlag,
    ),
    limit: positiveIntFlag("limit", { description: "Max rows", defaultValue: 100 }),
  },
  Effect.fn(function* (args) {
    const { limit } = args;
    const api = yield* apiClient;

    const resourceType = args["resource-type"]
      ? yield* parseResourceTypes(args["resource-type"])
      : undefined;

    const { items, hasMore } = yield* collectCursor(limit, (page) =>
      api["audit-logs"].list({
        query: {
          ...(resourceType ? { resourceType } : {}),
          ...(args.from ? { from: args.from } : {}),
          ...(args.to ? { to: args.to } : {}),
          ...compact(page),
        },
      }),
    );

    yield* printList(
      ["ID", "Action", "Resource Type", "Resource ID", "Actor", "Source", "Created"],
      items.map((log) => [
        log.id,
        log.action,
        log.resourceType,
        log.resourceId ?? "-",
        log.actorEmail,
        log.source,
        log.createdAt,
      ]),
      "No audit log entries found.",
    );
    if (hasMore) {
      yield* printHuman(
        `Showing the newest ${String(items.length)} entries; older ones exist. Raise --limit to see them.`,
      );
    }
  }, runCommand()),
).pipe(Command.withDescription("List audit log entries"));
