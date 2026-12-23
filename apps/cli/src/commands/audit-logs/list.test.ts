import { it } from "@effect/vitest";
import { Effect } from "effect";
import { range } from "es-toolkit";

import { runStubbedCommand } from "../../lib/test-command";
import { listCommand } from "./list";

import type { ApiClient } from "../../services/api-client";

const entry = (index: number) => ({
  id: `log-${String(index)}`,
  action: "project.create",
  resourceType: "project",
  resourceId: null,
  actorEmail: "dev@example.com",
  source: "cli",
  createdAt: "2026-01-01T00:00:00.000Z",
});

/** A server that gives at most 100 entries a request. */
const apiWith = (total: number) =>
  ({
    "audit-logs": {
      list: ({ query }: { readonly query: { readonly limit: number; readonly cursor?: string } }) =>
        Effect.sync(() => {
          const start = Number(query.cursor ?? 0);
          const end = Math.min(total, start + Math.min(query.limit, 100));
          return {
            items: range(start, end).map(entry),
            nextCursor: end < total ? String(end) : null,
          };
        }),
    },
  }) as unknown as ApiClient;

describe("audit-logs list", () => {
  it.effect("--limit above 100 returns that many entries", () =>
    Effect.gen(function* () {
      const { stdout } = yield* runStubbedCommand(listCommand, ["--limit", "250"], {
        api: apiWith(500),
        json: true,
      });
      const { data } = JSON.parse(stdout) as { readonly data: { readonly items: unknown[] } };
      expect(data.items).toHaveLength(250);
      expect(data.items.at(-1)).toMatchObject({ ID: "log-249" });
    }),
  );

  it.effect("says when older entries were left out, and only then", () =>
    Effect.gen(function* () {
      const { stdout } = yield* runStubbedCommand(listCommand, [], { api: apiWith(101) });
      expect(stdout).toContain("Showing the newest 100 entries; older ones exist.");
    }),
  );

  it.effect("stays quiet when every entry is shown", () =>
    Effect.gen(function* () {
      const { stdout } = yield* runStubbedCommand(listCommand, [], { api: apiWith(3) });
      expect(stdout).toContain("log-2");
      expect(stdout).not.toContain("older ones exist");
    }),
  );
});
