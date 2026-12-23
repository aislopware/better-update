import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";
import { Kysely, sql } from "kysely";

import { provideCloudflareEnv } from "../../../src/cloudflare/context";
import { makeD1Dialect } from "../../../src/cloudflare/d1-dialect";
import { AdminUsersRepo, AdminUsersRepoLive } from "../../../src/repositories/admin-users";
import { BranchRepo, BranchRepoLive } from "../../../src/repositories/branches";
import { BuildRepo, BuildRepoLive } from "../../../src/repositories/builds";
import { ChannelRepo, ChannelRepoLive } from "../../../src/repositories/channels";
import { channelReferencesBranch } from "../../../src/repositories/channels-sql";
import { DeviceRepo, DeviceRepoLive } from "../../../src/repositories/devices";
import { ProjectRepo, ProjectRepoLive } from "../../../src/repositories/projects";
import { projectFilter } from "../../../src/repositories/projects-sql";
import { UpdateRepo, UpdateRepoLive } from "../../../src/repositories/updates";
import { runWithLayerAndEnv } from "../../helpers/runtime";

import type { DB } from "../../../src/db/schema";

// The search box behind every list, seeded with the same three texts: one longer
// than D1's 50-byte LIKE ceiling, and a pair that differ only where `_` would
// act as a wildcard. `Đ` folds in JS but not in SQLite's ASCII-only `lower()`.
const LONG = "fix(checkout): Đừng tính tiền hai lần khi mạng thử lại nhiều lần";
const UNDERSCORE = "release_candidate";
const DASH = "release-candidate";
const TEXTS = [LONG, UNDERSCORE, DASH] as const;

const ORG = "org-list-search";
const PROJECT = "proj-list-search";
const BRANCH = "branch-list-search-0";

const reposLayer = Layer.mergeAll(
  AdminUsersRepoLive,
  BranchRepoLive,
  BuildRepoLive,
  ChannelRepoLive,
  DeviceRepoLive,
  ProjectRepoLive,
  UpdateRepoLive,
);

const run = async <Ret, Err>(
  effect: Effect.Effect<Ret, Err, Layer.Success<typeof reposLayer>>,
): Promise<Ret> => runWithLayerAndEnv(effect, reposLayer, env);

const page = { limit: 10, offset: 0 } as const;
const newestFirst = { sort: "createdAt", order: "desc", ...page } as const;

/** Each list's search, reduced to the matched texts and the reported total. */
const searches = {
  branches: async (query: string) => {
    const result = await run(
      BranchRepo.use((repo) => repo.findByProject({ projectId: PROJECT, query, ...newestFirst })),
    );
    return { total: result.total, texts: result.items.map((item) => item.name) };
  },
  channels: async (query: string) => {
    const result = await run(
      ChannelRepo.use((repo) => repo.findByProject({ projectId: PROJECT, query, ...newestFirst })),
    );
    return { total: result.total, texts: result.items.map((item) => item.name) };
  },
  builds: async (query: string) => {
    const result = await run(
      BuildRepo.use((repo) => repo.list({ projectId: PROJECT, query, ...newestFirst })),
    );
    return { total: result.total, texts: result.items.map((item) => item.message) };
  },
  updates: async (query: string) => {
    const result = await run(
      UpdateRepo.use((repo) => repo.findByProject({ projectId: PROJECT, query, ...newestFirst })),
    );
    return { total: result.total, texts: result.items.map((item) => item.message) };
  },
  "admin users": async (query: string) => {
    const result = await run(AdminUsersRepo.use((repo) => repo.list({ search: query, ...page })));
    return { total: result.total, texts: result.items.map((item) => item.name) };
  },
  devices: async (query: string) => {
    const result = await run(
      DeviceRepo.use((repo) => repo.findByOrg({ organizationId: ORG, query, ...newestFirst })),
    );
    return { total: result.total, texts: result.items.map((item) => item.name) };
  },
  projects: async (query: string) => {
    const result = await run(
      ProjectRepo.use((repo) => repo.findByOrg({ organizationId: ORG, query, ...newestFirst })),
    );
    return { total: result.total, texts: result.items.map((item) => item.name) };
  },
};

const lists = Object.entries(searches).map(([list, search]) => ({ list, search }));

beforeAll(async () => {
  const at = "2024-01-01T00:00:00Z";
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Search Org', ?, ?)`,
    ).bind(ORG, ORG, at),
    ...TEXTS.flatMap((text, index) => {
      const projectId = index === 0 ? PROJECT : `${PROJECT}-${index}`;
      return [
        env.DB.prepare(
          `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, ?, ?, ?)`,
        ).bind(projectId, ORG, text, projectId, at),
        env.DB.prepare(
          `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, ?, ?)`,
        ).bind(`branch-list-search-${index}`, PROJECT, text, at),
        env.DB.prepare(
          `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "created_at") VALUES (?, ?, ?, ?, ?)`,
        ).bind(`channel-list-search-${index}`, PROJECT, text, BRANCH, at),
        env.DB.prepare(
          `INSERT INTO "builds" ("id", "project_id", "platform", "distribution", "message", "created_at") VALUES (?, ?, 'ios', 'ad-hoc', ?, ?)`,
        ).bind(`build-list-search-${index}`, PROJECT, text, at),
        env.DB.prepare(
          `INSERT INTO "updates" ("id", "branch_id", "group_id", "message", "platform", "runtime_version", "created_at") VALUES (?, ?, ?, ?, 'ios', '1.0.0', ?)`,
        ).bind(`update-list-search-${index}`, BRANCH, `group-list-search-${index}`, text, at),
        env.DB.prepare(
          `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES (?, ?, ?, 1, ?, ?)`,
        ).bind(`user-list-search-${index}`, text, `search-${index}@example.com`, at, at),
        env.DB.prepare(
          `INSERT INTO "devices" ("id", "organization_id", "identifier", "name", "device_class", "enabled", "created_at", "updated_at") VALUES (?, ?, ?, ?, 'IPHONE', 1, ?, ?)`,
        ).bind(`device-list-search-${index}`, ORG, `synthetic-udid-${index}`, text, at, at),
      ];
    }),
  ]);
});

describe("list search", () => {
  it.each(lists)("$list finds a pasted text longer than 50 bytes", async ({ search }) => {
    await expect(search(LONG)).resolves.toStrictEqual({ total: 1, texts: [LONG] });
  });

  it.each(lists)("$list folds ASCII case around accented letters", async ({ search }) => {
    await expect(search("FIX(checkout): Đừng")).resolves.toStrictEqual({
      total: 1,
      texts: [LONG],
    });
  });

  it.each(lists)("$list reads _ and % literally", async ({ search }) => {
    await expect(search("release_c")).resolves.toStrictEqual({ total: 1, texts: [UNDERSCORE] });
    // Under three characters, where devices and projects do without full text.
    await expect(search("_")).resolves.toStrictEqual({ total: 1, texts: [UNDERSCORE] });
    await expect(search("%")).resolves.toStrictEqual({ total: 0, texts: [] });
  });

  // Two code points but three UTF-16 units: the trigram index does not hold it.
  it("devices find a short term holding an emoji", async () => {
    await env.DB.prepare(
      `INSERT INTO "devices" ("id", "organization_id", "identifier", "name", "device_class", "enabled", "created_at", "updated_at") VALUES ('device-list-search-emoji', ?, 'synthetic-udid-emoji', 'phone🚀', 'IPHONE', 1, '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z')`,
    )
      .bind(ORG)
      .run();

    await expect(searches.devices("e🚀")).resolves.toStrictEqual({ total: 1, texts: ["phone🚀"] });
  });
});

const db = new Kysely<DB>({ dialect: makeD1Dialect({ database: env.DB.withSession() }) });

describe(channelReferencesBranch, () => {
  it("matches per row of an unaliased branches table, whatever the project", async () => {
    const at = "2024-01-01T00:00:00Z";
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES ('branch-other-project', ?, 'main', ?)`,
      ).bind(`${PROJECT}-1`, at),
      env.DB.prepare(
        `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "created_at") VALUES ('channel-other-project', ?, 'main', 'branch-other-project', ?)`,
      ).bind(`${PROJECT}-1`, at),
    ]);

    const rows = await db
      .selectFrom("branches")
      .select((eb) => [
        "branches.id",
        eb
          .selectFrom("channels")
          .select((inner) => inner.fn.countAll<number>().as("count"))
          .where(channelReferencesBranch("channels", sql.ref("branches.id")))
          .as("channels"),
      ])
      .where("branches.id", "in", [BRANCH, "branch-other-project"])
      .orderBy("branches.id")
      .execute();

    expect(rows).toStrictEqual([
      { id: BRANCH, channels: TEXTS.length },
      { id: "branch-other-project", channels: 1 },
    ]);
  });
});

describe("query plans of the list reads", () => {
  interface Statement {
    readonly sql: string;
    readonly parameters: readonly unknown[];
  }

  const explain = async ({ sql: text, parameters }: Statement) => {
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${text}`)
      .bind(...parameters)
      .all<{ detail: string }>();
    return results.map((row) => row.detail).join("\n");
  };

  const planOf = async (query: { readonly compile: () => Statement }) => explain(query.compile());

  /** Every statement the device list sends for a search, as the repository built it. */
  const deviceSearchStatements = async (query: string) => {
    const statements: Statement[] = [];
    const session = env.DB.withSession("first-primary");
    const recorder = {
      prepare: (text: string) => ({
        bind: (...parameters: unknown[]) => {
          statements.push({ sql: text, parameters });
          return session.prepare(text).bind(...parameters);
        },
      }),
      batch: async (prepared: D1PreparedStatement[]) => session.batch(prepared),
    } as unknown as D1DatabaseSession;
    await Effect.runPromise(
      provideCloudflareEnv(
        DeviceRepo.use((repo) =>
          repo.findByOrg({ organizationId: ORG, query, ...newestFirst }),
        ).pipe(Effect.provide(DeviceRepoLive)),
        env,
        recorder,
      ),
    );
    return statements;
  };

  it("runs the full-text match once, not once per project", async () => {
    const plan = await planOf(
      db
        .selectFrom("projects")
        .select("projects.id")
        .where(projectFilter(ORG, "release", "all", undefined)),
    );

    expect(plan).toMatch(/LIST SUBQUERY \d+\nSCAN projects_fts VIRTUAL TABLE/u);
  });

  it("runs the full-text match once, not once per device", async () => {
    const statements = await deviceSearchStatements("release");
    const plans = await Promise.all(statements.map(explain));

    // The count and the page.
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan).toMatch(/LIST SUBQUERY \d+\nSCAN devices_fts VIRTUAL TABLE/u);
      expect(plan).not.toMatch(/CORRELATED/u);
    }
  });

  it("looks for a branch's channels inside its own project", async () => {
    const plan = await planOf(
      db
        .updateTable("channels")
        .set({ cache_version: 1 })
        .where(channelReferencesBranch("channels", sql.val(BRANCH))),
    );

    expect(plan).toMatch(/SEARCH channels USING INDEX \S+ \(project_id=\?/u);
    expect(plan).not.toMatch(/SCAN channels/u);
  });
});
