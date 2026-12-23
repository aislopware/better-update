import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";

import { deleteUnlinkedAssets, sweepUnlinkedAssets } from "../../src/application/update-storage";
import { BundleRepo, BundleRepoLive } from "../../src/repositories/bundle";
import { UpdateRepo, UpdateRepoLive } from "../../src/repositories/updates";
import { runWithLayerAndEnv } from "../helpers/runtime";

import type { BundleRepository } from "../../src/repositories/bundle";
import type { UpdateRepository } from "../../src/repositories/updates";

// Assets lose their last update when a branch or a project is deleted, and a
// publish that never finished leaves some that never had one.

const OLD = "2020-01-01T00:00:00.000Z";

const suffix = crypto.randomUUID().slice(0, 8);
const updateId = `update-ua-${suffix}`;

const run = async <Success, Failure>(
  effect: Effect.Effect<Success, Failure, BundleRepo | UpdateRepo>,
  overrides: {
    readonly update?: (repo: UpdateRepository) => Partial<UpdateRepository>;
    readonly bundle?: Partial<BundleRepository>;
  } = {},
) =>
  runWithLayerAndEnv(
    effect,
    Layer.merge(
      Layer.effect(
        UpdateRepo,
        UpdateRepo.pipe(Effect.map((repo) => ({ ...repo, ...overrides.update?.(repo) }))),
      ).pipe(Layer.provide(UpdateRepoLive)),
      Layer.effect(
        BundleRepo,
        BundleRepo.pipe(Effect.map((repo) => ({ ...repo, ...overrides.bundle }))),
      ).pipe(Layer.provide(BundleRepoLive)),
    ),
    env,
  );

const storeAsset = async (name: string, createdAt = OLD) => {
  const hash = `ua-${name}-${suffix}`;
  await env.DB.prepare(
    `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at") VALUES (?, 'image/png', 'png', 1, ?, ?)`,
  )
    .bind(hash, `assets/${hash}`, createdAt)
    .run();
  await env.ASSETS_BUCKET.put(`assets/${hash}`, "x");
  return hash;
};

const linkAsset = async (hash: string) =>
  env.DB.prepare(
    `INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash") VALUES (?, ?, ?)`,
  )
    .bind(updateId, `key-${hash}`, hash)
    .run();

const isStored = async (hash: string) => {
  const row = await env.DB.prepare(`SELECT "hash" FROM "assets" WHERE "hash" = ?`)
    .bind(hash)
    .first();
  const object = await env.ASSETS_BUCKET.head(`assets/${hash}`);
  return { row: row !== null, object: object !== null };
};

const STORED = { row: true, object: true };
const GONE = { row: false, object: false };

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Org', ?, '2020-01-01')`,
    ).bind(`org-ua-${suffix}`, `ua-org-${suffix}`),
    env.DB.prepare(
      `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Project', ?, ?)`,
    ).bind(`proj-ua-${suffix}`, `org-ua-${suffix}`, `ua-app-${suffix}`, OLD),
    env.DB.prepare(
      `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, 'main', ?)`,
    ).bind(`branch-ua-${suffix}`, `proj-ua-${suffix}`, OLD),
    env.DB.prepare(
      `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "created_at") VALUES (?, ?, '1.0.0', 'ios', 'update', '{}', ?, ?)`,
    ).bind(updateId, `branch-ua-${suffix}`, `group-ua-${suffix}`, OLD),
  ]);
});

describe("unlinked assets among given hashes", () => {
  it("deletes only the given assets no update links to", async () => {
    const linked = await storeAsset("linked");
    const unlinked = await storeAsset("unlinked");
    const other = await storeAsset("other");
    await linkAsset(linked);

    await run(deleteUnlinkedAssets({ hashes: [linked, unlinked] }));

    await expect(isStored(linked)).resolves.toStrictEqual(STORED);
    await expect(isStored(unlinked)).resolves.toStrictEqual(GONE);
    await expect(isStored(other)).resolves.toStrictEqual(STORED);
  });

  it("keeps the bytes of an asset a publish links while it runs", async () => {
    const hash = await storeAsset("racing");

    await run(deleteUnlinkedAssets({ hashes: [hash] }), {
      update: (repo) => ({
        claimUnlinkedAssets: (params) =>
          Effect.promise(async () => linkAsset(hash)).pipe(
            Effect.andThen(repo.claimUnlinkedAssets(params)),
          ),
      }),
    });

    await expect(isStored(hash)).resolves.toStrictEqual(STORED);
  });

  it("leaves no row that would stop a new upload when R2 fails, and logs the key", async () => {
    const hash = await storeAsset("unlucky");
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    onTestFinished(() => {
      logged.mockRestore();
    });

    await run(deleteUnlinkedAssets({ hashes: [hash] }).pipe(Effect.ignoreCause), {
      bundle: { deleteObjects: () => Effect.die(new Error("R2 unavailable")) },
    });

    await expect(isStored(hash)).resolves.toStrictEqual({ row: false, object: true });
    expect(JSON.stringify(logged.mock.calls)).toContain(`assets/${hash}`);
  });
});

describe("unlinked asset sweep", () => {
  it("deletes old assets no update links to and keeps the rest", async () => {
    const abandoned = await storeAsset("abandoned");
    const linked = await storeAsset("in-use");
    // Registered by a publish that may still be running.
    const fresh = await storeAsset("fresh", new Date().toISOString());
    await linkAsset(linked);

    await run(sweepUnlinkedAssets);

    await expect(isStored(abandoned)).resolves.toStrictEqual(GONE);
    await expect(isStored(linked)).resolves.toStrictEqual(STORED);
    await expect(isStored(fresh)).resolves.toStrictEqual(STORED);
  });

  it("takes a bounded number per run, in deletes R2 accepts, and the next run goes on", async () => {
    await env.DB.prepare(
      `WITH RECURSIVE "n" ("i") AS (SELECT 1 UNION ALL SELECT "i" + 1 FROM "n" WHERE "i" < 10050)
       INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at")
       SELECT 'bulk-' || "i", 'image/png', 'png', 1, 'assets/bulk-' || "i", ? FROM "n"`,
    )
      .bind(OLD)
      .run();
    const deletes: (readonly string[])[] = [];
    const bundle: Partial<BundleRepository> = {
      deleteObjects: ({ keys }) =>
        Effect.sync(() => {
          deletes.push(keys);
        }),
    };

    await expect(run(sweepUnlinkedAssets, { bundle })).resolves.toBe(10_000);
    await expect(run(sweepUnlinkedAssets, { bundle })).resolves.toBe(50);
    expect(new Set(deletes.flat()).size).toBe(10_050);
    expect(Math.max(...deletes.map((keys) => keys.length))).toBeLessThanOrEqual(1000);
  });
});
