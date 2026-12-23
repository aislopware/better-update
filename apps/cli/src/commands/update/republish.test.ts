import { it } from "@effect/vitest";
import { Effect } from "effect";

import { pagedList, runStubbedCommand } from "../../lib/test-command";
import { republishCommand } from "./republish";

import type { StubOptions } from "../../lib/test-command";
import type { ApiClient } from "../../services/api-client";

type Row = Readonly<{
  id: string;
  groupId: string;
  platform: "ios" | "android";
  branchId: string;
  isEmbedded: boolean;
  rolloutPercentage: number;
}>;

const row = (
  groupId: string,
  platform: Row["platform"],
  branchId = "br_main",
  rolloutPercentage = 100,
): Row => ({
  id: `${groupId}_${platform}`,
  groupId,
  platform,
  branchId,
  isEmbedded: false,
  rolloutPercentage,
});

// Newest first. Both projects have a `main` branch and a `production` channel.
const ROWS: Readonly<Record<string, readonly Row[]>> = {
  "project-1": [
    ...Array.from({ length: 30 }, (_, index) => row(`ios-only-${String(index)}`, "ios")),
    row("both", "ios"),
    row("both", "android"),
  ],
  "project-2": [row("other", "ios", "br_other"), row("other", "android", "br_other")],
  // Both platforms of the newest group are pulled.
  "project-3": [
    row("pulled", "ios", "br_pulled", 0),
    row("pulled", "android", "br_pulled", 0),
    row("before", "ios", "br_pulled"),
  ],
  // Only the iOS half of the newest group is; the Android one is still rolling out.
  "project-4": [row("half", "ios", "br_half", 0), row("half", "android", "br_half", 10)],
};

const BRANCH_IDS: Readonly<Record<string, string>> = {
  "project-1": "br_main",
  "project-2": "br_other",
  "project-3": "br_pulled",
  "project-4": "br_half",
};

interface ProjectQuery {
  readonly query: { readonly projectId: string; readonly page?: number; readonly limit: number };
}

interface UpdatesQuery extends ProjectQuery {
  readonly query: ProjectQuery["query"] & {
    readonly branchId: readonly string[];
    readonly platform?: string;
  };
}

/** Runs `update republish <args> --to-channel live` and records what it sends. */
const republish = (args: readonly string[], options: Partial<StubOptions> = {}) =>
  Effect.gen(function* () {
    const payloads: unknown[] = [];
    const branchListings: ProjectQuery["query"][] = [];
    const api = {
      channels: {
        list: (request: ProjectQuery) =>
          pagedList([
            { name: "production", branchId: BRANCH_IDS[request.query.projectId] },
            { name: "staging", branchId: "br_empty" },
          ])(request),
      },
      branches: {
        list: (request: ProjectQuery) =>
          Effect.suspend(() => {
            branchListings.push(request.query);
            return pagedList([{ id: BRANCH_IDS[request.query.projectId], name: "main" }])(request);
          }),
      },
      updates: {
        list: (request: UpdatesQuery) =>
          pagedList(
            (ROWS[request.query.projectId] ?? []).filter(
              (update) =>
                request.query.branchId.includes(update.branchId) &&
                (request.query.platform === undefined ||
                  update.platform === request.query.platform),
            ),
          )(request),
        getGroup: ({ params }: { readonly params: { readonly groupId: string } }) => {
          const items = Object.values(ROWS)
            .flat()
            .filter((update) => update.groupId === params.groupId);
          return items.length === 0
            ? Effect.fail({ _tag: "NotFound", message: "Update group not found" })
            : Effect.succeed({ items });
        },
        republish: ({ payload }: { readonly payload: unknown }) =>
          Effect.sync(() => {
            payloads.push(payload);
            return { updates: [] };
          }),
      },
    } as unknown as ApiClient;
    const result = yield* runStubbedCommand(republishCommand, [...args, "--to-channel", "live"], {
      api,
      ...options,
    });
    return { ...result, payloads, branchListings };
  });

const UNLINKED = { linked: false } as const;

describe("update republish source", () => {
  it.effect("takes the latest group of a channel's branch without listing branches", () =>
    Effect.gen(function* () {
      const { payloads, branchListings } = yield* republish(["--channel", "production"]);
      expect(branchListings).toStrictEqual([]);
      expect(payloads).toStrictEqual([{ sourceGroupId: "ios-only-0", destinationChannel: "live" }]);
    }),
  );

  it.effect("finds a platform's latest update behind many updates of the other one", () =>
    Effect.gen(function* () {
      const { payloads } = yield* republish(["--branch", "main", "--platform", "android"]);
      expect(payloads).toStrictEqual([
        { sourceUpdateId: "both_android", destinationChannel: "live" },
      ]);
    }),
  );

  it.effect("names the channel when its branch has no update", () =>
    Effect.gen(function* () {
      const { payloads, stderr } = yield* republish(["--channel", "staging"]);
      expect(payloads).toStrictEqual([]);
      expect(stderr).toBe('No updates found on the branch of channel "staging".');
    }),
  );

  it.effect.each([UNLINKED, {}])(
    "--project-id is the project a name is looked up in (%j)",
    (options) =>
      Effect.gen(function* () {
        const { payloads } = yield* republish(
          ["--branch", "main", "--project-id", "project-2"],
          options,
        );
        expect(payloads).toStrictEqual([{ sourceGroupId: "other", destinationChannel: "live" }]);
      }),
  );

  it.effect("refuses an empty --project-id instead of using the linked project", () =>
    Effect.gen(function* () {
      const error = yield* republish(["--branch", "main", "--project-id", ""]).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "ShowHelp" });
    }),
  );

  it.effect("a name needs a project", () =>
    Effect.gen(function* () {
      const { payloads, exitCode } = yield* republish(["--branch", "main"], UNLINKED);
      expect(payloads).toStrictEqual([]);
      expect(exitCode).toBe(4);
    }),
  );

  it.effect("--group and --update work without a linked project", () =>
    Effect.gen(function* () {
      const platform = yield* republish(["--group", "both", "--platform", "ios"], UNLINKED);
      expect(platform.payloads).toStrictEqual([
        { sourceUpdateId: "both_ios", destinationChannel: "live" },
      ]);
      const update = yield* republish(["--update", "both_ios"], UNLINKED);
      expect(update.payloads).toStrictEqual([
        { sourceUpdateId: "both_ios", destinationChannel: "live" },
      ]);
    }),
  );

  it.effect.each(["ios-only-0", "unknown"])("says that group %s has no such platform", (group) =>
    Effect.gen(function* () {
      const { payloads, stderr } = yield* republish(["--group", group, "--platform", "android"]);
      expect(payloads).toStrictEqual([]);
      expect(stderr).toBe(`Group ${group} has no android update.`);
    }),
  );
});

describe("update republish of an update that was pulled to 0%", () => {
  it.effect.each([
    [["--branch", "main"], 'branch "main"'],
    [["--branch", "main", "--platform", "ios"], 'branch "main"'],
    [["--channel", "production"], 'the branch of channel "production"'],
  ] as const)("is refused when %j finds it", ([source, label]) =>
    Effect.gen(function* () {
      const { payloads, stderr } = yield* republish([...source, "--project-id", "project-3"]);
      expect(payloads).toStrictEqual([]);
      expect(stderr).toBe(
        `The newest update on ${label} is pulled: pulled_ios (ios) is at 0%. Nothing was published. Name the one to copy with --group or --update.`,
      );
    }),
  );

  it.effect("is refused for the group when only one platform was pulled", () =>
    Effect.gen(function* () {
      const source = ["--branch", "main", "--project-id", "project-4"];
      const { payloads, stderr } = yield* republish(source);
      expect(payloads).toStrictEqual([]);
      expect(stderr).toContain("--platform android");

      const live = yield* republish([...source, "--platform", "android"]);
      expect(live.payloads).toStrictEqual([
        { sourceUpdateId: "half_android", destinationChannel: "live" },
      ]);
    }),
  );

  it.effect("is copied when it is named", () =>
    Effect.gen(function* () {
      const update = yield* republish(["--update", "pulled_ios"]);
      expect(update.payloads).toStrictEqual([
        { sourceUpdateId: "pulled_ios", destinationChannel: "live" },
      ]);
      const group = yield* republish(["--group", "pulled"]);
      expect(group.payloads).toStrictEqual([
        { sourceGroupId: "pulled", destinationChannel: "live" },
      ]);
    }),
  );
});

describe("update republish --rollout-percentage", () => {
  const run = (args: readonly string[], serverConfig: Readonly<Record<string, unknown>>) =>
    republish(["--group", "g", ...args], { serverConfig });
  const destination = { sourceGroupId: "g", destinationChannel: "live" };

  it.effect("sends the percentage with the republish, so nobody gets the copy first", () =>
    Effect.gen(function* () {
      const { payloads } = yield* run(["--rollout-percentage", "10"], { republishRollout: true });
      expect(payloads).toStrictEqual([{ ...destination, rolloutPercentage: 10 }]);
    }),
  );

  it.effect.each(["", "0", "150", "10%"])("refuses %j before anything is published", (value) =>
    Effect.gen(function* () {
      const error = yield* run(["--rollout-percentage", value], { republishRollout: true }).pipe(
        Effect.flip,
      );
      expect(error).toMatchObject({ _tag: "ShowHelp" });
    }),
  );

  it.effect("publishes nothing on a server that would ignore the percentage", () =>
    Effect.gen(function* () {
      const { payloads, stderr } = yield* run(["--rollout-percentage", "10"], {});
      expect(payloads).toStrictEqual([]);
      expect(stderr).toContain("Upgrade the server");
    }),
  );

  it.effect("needs no server support without a partial rollout", () =>
    Effect.gen(function* () {
      const plain = yield* run([], {});
      expect(plain.payloads).toStrictEqual([destination]);
      const full = yield* run(["--rollout-percentage", "100"], {});
      expect(full.payloads).toStrictEqual([{ ...destination, rolloutPercentage: 100 }]);
    }),
  );
});
