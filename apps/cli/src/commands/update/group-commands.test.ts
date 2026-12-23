import { it } from "@effect/vitest";
import { Effect } from "effect";

import { AuthRequiredError } from "../../lib/exit-codes";
import { LINKED_PROJECT, pagedList, runStubbedCommand } from "../../lib/test-command";
import { editCommand } from "./edit";
import { embeddedListCommand } from "./embedded";
import { insightsCommand } from "./insights";
import { listCommand } from "./list";
import { revertRolloutCommand } from "./revert-rollout";

import type { ApiClient } from "../../services/api-client";

const row = (platform: "ios" | "android", extra: Readonly<Record<string, unknown>> = {}) => ({
  id: `upd-${platform}`,
  platform,
  branchId: "br-main",
  groupId: "group-1",
  isEmbedded: false,
  ...extra,
});

/** As the server does: a 404 for an unknown group, any project's group otherwise. */
const getGroup = (rows: readonly ReturnType<typeof row>[]) => () =>
  rows.length === 0
    ? Effect.fail({ _tag: "NotFound", message: "Update group not found" })
    : Effect.succeed({ items: rows });

/** Records each rollout change; the ids in `refused` fail with the given error. */
const rolloutApi = (
  rows: readonly ReturnType<typeof row>[],
  refused: Readonly<Record<string, unknown>> = {},
) => {
  const changed: [string, number][] = [];
  const change = (id: string, percentage: number) =>
    Effect.suspend(() => {
      const error = refused[id];
      if (error !== undefined) {
        return Effect.fail(error);
      }
      changed.push([id, percentage]);
      return Effect.succeed({ id, rolloutPercentage: percentage });
    });
  const api = {
    branches: { list: pagedList([{ id: "br-main", name: "main" }]) },
    updates: {
      getGroup: getGroup(rows),
      editRollout: (request: {
        readonly params: { readonly id: string };
        readonly payload: { readonly percentage: number };
      }) => change(request.params.id, request.payload.percentage),
      revertRollout: (request: { readonly params: { readonly id: string } }) =>
        change(request.params.id, 0),
    },
  } as unknown as ApiClient;
  return { api, changed };
};

const superseded = {
  _tag: "Conflict",
  message: "Update upd-ios is no longer what devices receive",
};

describe("update edit", () => {
  it.effect("changes the group's published updates without listing the project's updates", () =>
    Effect.gen(function* () {
      const { api, changed } = rolloutApi([
        row("android"),
        row("ios"),
        row("ios", { id: "upd-embedded", isEmbedded: true }),
      ]);
      const { exitCode, stdout } = yield* runStubbedCommand(
        editCommand,
        ["group-1", "--rollout-percentage", "20"],
        { api },
      );
      expect(exitCode).toBe(0);
      expect(changed).toStrictEqual([
        ["upd-ios", 20],
        ["upd-android", 20],
      ]);
      expect(stdout).toContain("Set rollout to 20% for 2 update(s) in group group-1.");
    }),
  );

  it.effect.each([
    ["an unknown group", []],
    ["a group of another project", [row("ios", { branchId: "br-other-project" })]],
    ["an embedded baseline", [row("ios", { isEmbedded: true })]],
  ] as const)("changes nothing for %s", ([, rows]) =>
    Effect.gen(function* () {
      const { api, changed } = rolloutApi(rows);
      const { exitCode, stderr } = yield* runStubbedCommand(
        editCommand,
        ["group-1", "--rollout-percentage", "20"],
        { api },
      );
      expect(exitCode).toBe(2);
      expect(stderr).toBe("No updates found for group group-1.");
      expect(changed).toStrictEqual([]);
    }),
  );

  it.effect.each(["", "0", "150", "10%"])("refuses the percentage %j", (value) =>
    Effect.gen(function* () {
      const { api, changed } = rolloutApi([row("ios")]);
      const error = yield* runStubbedCommand(
        editCommand,
        ["group-1", "--rollout-percentage", value],
        { api },
      ).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "ShowHelp" });
      expect(changed).toStrictEqual([]);
    }),
  );
});

describe("update revert-rollout", () => {
  it.effect("reports what changed as one JSON document", () =>
    Effect.gen(function* () {
      const { api } = rolloutApi([row("ios")]);
      const { stdout } = yield* runStubbedCommand(revertRolloutCommand, ["group-1"], {
        api,
        json: true,
      });
      expect(JSON.parse(stdout)).toMatchObject({
        ok: true,
        data: {
          groupId: "group-1",
          changed: [{ platform: "ios", updateId: "upd-ios", rolloutPercentage: 0 }],
          refused: [],
        },
      });
    }),
  );

  it.effect("still stops the other platform when one is refused, then fails with both", () =>
    Effect.gen(function* () {
      const { api, changed } = rolloutApi([row("ios"), row("android")], { "upd-ios": superseded });
      const { exitCode, stdout } = yield* runStubbedCommand(revertRolloutCommand, ["group-1"], {
        api,
        json: true,
      });
      expect(changed).toStrictEqual([["upd-android", 0]]);
      expect(exitCode).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({
        ok: false,
        error: { tag: "Conflict" },
        data: {
          changed: [{ platform: "android", updateId: "upd-android", rolloutPercentage: 0 }],
          refused: [{ platform: "ios", updateId: "upd-ios" }],
        },
      });
    }),
  );

  it.effect("prints a line per platform and which ones did not change", () =>
    Effect.gen(function* () {
      const { api } = rolloutApi([row("ios"), row("android")], { "upd-ios": superseded });
      const { stdout, stderr } = yield* runStubbedCommand(revertRolloutCommand, ["group-1"], {
        api,
      });
      expect(stdout).toMatch(/^ios \(upd-ios\): refused, .*no longer what devices receive$/mu);
      expect(stdout).toMatch(/^android \(upd-android\): changed, now at 0%$/mu);
      expect(stdout).not.toContain("Reverted rollout for");
      expect(stderr).toContain("Not changed: ios (upd-ios).");
    }),
  );

  it.effect("keeps a refused login as such while nothing has changed", () =>
    Effect.gen(function* () {
      const expired = new AuthRequiredError({ message: "Your login is no longer valid." });
      const { api } = rolloutApi([row("ios")], { "upd-ios": expired });
      const { exitCode, stderr } = yield* runStubbedCommand(revertRolloutCommand, ["group-1"], {
        api,
      });
      expect(exitCode).toBe(3);
      expect(stderr).not.toContain("Not changed");
    }),
  );
});

describe("update insights", () => {
  const insightsApi = (unavailableId: string) =>
    ({
      branches: { list: pagedList([{ id: "br-main", name: "main" }]) },
      updates: { getGroup: getGroup([row("ios"), row("android")]) },
      analytics: {
        updates: ({ query }: { readonly query: { readonly updateId: string } }) =>
          Effect.succeed({
            totalRequests: 1,
            uniqueDevices: 1,
            byResponseType: { manifest: 1, directive: 0, no_update: 0 },
            unavailable: query.updateId === unavailableId,
          }),
      },
    }) as unknown as ApiClient;

  it.effect("flags numbers that are missing rather than zero", () =>
    Effect.gen(function* () {
      const { stdout } = yield* runStubbedCommand(insightsCommand, ["group-1"], {
        api: insightsApi("upd-android"),
        json: true,
      });
      expect(JSON.parse(stdout)).toMatchObject({
        data: {
          updates: 2,
          unavailable: true,
          items: [
            { platform: "ios", unavailable: false },
            { platform: "android", unavailable: true },
          ],
        },
      });
    }),
  );

  it.effect("says so in the human output", () =>
    Effect.gen(function* () {
      const { stdout } = yield* runStubbedCommand(insightsCommand, ["group-1"], {
        api: insightsApi("upd-ios"),
      });
      expect(stdout).toContain("Analytics unavailable");
    }),
  );
});

describe("listing updates", () => {
  const listed = (extra: Readonly<Record<string, unknown>>) => ({
    ...row("ios"),
    runtimeVersion: "1.0.0",
    rolloutPercentage: 100,
    isRollback: false,
    totalAssetSize: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  });

  const listApi = () => {
    const queries: unknown[] = [];
    const calls = { branches: 0 };
    const branches = pagedList([{ id: "br-main", name: "main" }]);
    return {
      queries,
      calls,
      api: {
        branches: {
          list: (request: Parameters<typeof branches>[0]) => {
            calls.branches += 1;
            return branches(request);
          },
        },
        updates: {
          list: ({ query }: { readonly query: unknown }) => {
            queries.push(query);
            return Effect.succeed({
              items: [listed({ branchName: "main" }), listed({ branchId: "br-older-server" })],
              total: 2,
              page: 1,
              limit: 20,
            });
          },
        },
      } as unknown as ApiClient,
    };
  };

  const commands = [
    [
      "update list",
      (args: readonly string[], api: ApiClient) =>
        runStubbedCommand(listCommand, args, { api, json: true }),
    ],
    [
      "update embedded:list",
      (args: readonly string[], api: ApiClient) =>
        runStubbedCommand(embeddedListCommand, args, { api, json: true }),
    ],
  ] as const;

  it.effect.each(commands)("%s names branches without listing them", ([, run]) =>
    Effect.gen(function* () {
      const { api, calls } = listApi();
      const { stdout } = yield* run([], api);
      expect(calls.branches).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        data: { items: [{ Branch: "main" }, { Branch: "br-older-server" }] },
      });
    }),
  );

  it.effect.each(commands)("%s --branch filters by the branch's id", ([, run]) =>
    Effect.gen(function* () {
      const { api, queries } = listApi();
      yield* run(["--branch", "main"], api);
      expect(queries).toMatchObject([{ projectId: LINKED_PROJECT, branchId: ["br-main"] }]);
    }),
  );
});
