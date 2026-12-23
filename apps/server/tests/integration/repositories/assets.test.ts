import { env } from "cloudflare:workers";
import { Effect } from "effect";

import { AssetRepo, AssetRepoLive } from "../../../src/repositories/assets";
import { runWithLayerAndEnv } from "../../helpers/runtime";

// ── Helpers ───────────────────────────────────────────────────────

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, AssetRepo>) =>
  runWithLayerAndEnv(effect, AssetRepoLive, env);

const seedAsset = async (hash: string, byteSize = 1024) =>
  env.DB.prepare(
    `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "content_checksum", "created_at") VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      hash,
      "application/javascript",
      ".js",
      byteSize,
      `assets/${hash}.js`,
      hash,
      "2026-01-01T00:00:00Z",
    )
    .run();

// ── Setup ─────────────────────────────────────────────────────────

beforeAll(async () => {
  await seedAsset("hash-001");
  await seedAsset("hash-002");
});

// ── Tests ─────────────────────────────────────────────────────────

describe("AssetRepo — D1 integration (Kysely + session)", () => {
  it("findByHash returns the model for a known hash", async () => {
    const asset = await run(
      Effect.gen(function* () {
        const repo = yield* AssetRepo;
        return yield* repo.findByHash({ hash: "hash-001" });
      }),
    );

    expect(asset).toMatchObject({
      hash: "hash-001",
      contentType: "application/javascript",
      fileExt: ".js",
      byteSize: 1024,
      r2Key: "assets/hash-001.js",
    });
  });

  it("findByHash returns null for an unknown hash", async () => {
    const asset = await run(
      Effect.gen(function* () {
        const repo = yield* AssetRepo;
        return yield* repo.findByHash({ hash: "hash-unknown" });
      }),
    );

    expect(asset).toBeNull();
  });

  it("findByHashes returns all matched assets", async () => {
    const assets = await run(
      Effect.gen(function* () {
        const repo = yield* AssetRepo;
        return yield* repo.findByHashes({ hashes: ["hash-001", "hash-002"] });
      }),
    );

    expect(assets).toHaveLength(2);
    expect(
      assets.map((asset) => asset.hash).toSorted((left, right) => left.localeCompare(right)),
    ).toStrictEqual(["hash-001", "hash-002"]);
  });

  it("insertBatch inserts new assets and silently ignores duplicates", async () => {
    await run(
      Effect.gen(function* () {
        const repo = yield* AssetRepo;
        yield* repo.insertBatch({
          assets: [
            {
              hash: "hash-003",
              contentType: "text/css",
              fileExt: ".css",
              byteSize: 512,
              r2Key: "assets/hash-003.css",
              contentChecksum: "hash-003",
            },
            // hash-001 already exists — ON CONFLICT DO NOTHING must leave it unchanged
            {
              hash: "hash-001",
              contentType: "application/javascript",
              fileExt: ".js",
              byteSize: 9999,
              r2Key: "assets/hash-001.js",
              contentChecksum: "hash-001",
            },
          ],
        });
      }),
    );

    const inserted = await env.DB.prepare(
      `SELECT "hash", "byte_size" FROM "assets" WHERE "hash" = ?`,
    )
      .bind("hash-003")
      .first<{ hash: string; byte_size: number }>();
    expect(inserted).toMatchObject({ hash: "hash-003", byte_size: 512 });

    const original = await env.DB.prepare(`SELECT "byte_size" FROM "assets" WHERE "hash" = ?`)
      .bind("hash-001")
      .first<{ byte_size: number }>();
    expect(original?.byte_size).toBe(1024);
  });

  it("updateByteSize updates the byte_size column", async () => {
    await run(
      Effect.gen(function* () {
        const repo = yield* AssetRepo;
        yield* repo.updateByteSize({ hash: "hash-002", byteSize: 2048 });
      }),
    );

    const row = await env.DB.prepare(`SELECT "byte_size" FROM "assets" WHERE "hash" = ?`)
      .bind("hash-002")
      .first<{ byte_size: number }>();
    expect(row?.byte_size).toBe(2048);
  });

  it("replaceMismatched rewrites a row only while it holds the values it replaces", async () => {
    await seedAsset("hash-bad");
    const verified = {
      hash: "hash-bad",
      contentType: "text/css",
      fileExt: "css",
      contentChecksum: "verified-checksum",
      replaced: { contentType: "application/javascript", contentChecksum: "hash-bad" },
    };
    const replaceThenUpload = Effect.gen(function* () {
      const repo = yield* AssetRepo;
      yield* repo.replaceMismatched(verified);
      const replaced = yield* repo.findByHash({ hash: "hash-bad" });
      yield* repo.updateByteSize({ hash: "hash-bad", byteSize: 77 });
      // A second publisher that read the bad row before the first one fixed it.
      yield* repo.replaceMismatched(verified);
      return { replaced, final: yield* repo.findByHash({ hash: "hash-bad" }) };
    });

    const { replaced, final } = await run(replaceThenUpload);

    expect(replaced).toMatchObject({
      contentType: "text/css",
      fileExt: "css",
      contentChecksum: "verified-checksum",
      byteSize: 0,
    });
    expect(final?.byteSize).toBe(77);
  });

  it("findUpdateIdsByHash returns the updates that use an asset, newest first", async () => {
    await seedAsset("hash-used");
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES ('org-used', 'Used Org', 'used-org', '2026-01-01T00:00:00Z')`,
      ),
      env.DB.prepare(
        `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES ('proj-used', 'org-used', 'Used', 'used', '2026-01-01T00:00:00Z')`,
      ),
      env.DB.prepare(
        `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES ('branch-used', 'proj-used', 'main', '2026-01-01T00:00:00Z')`,
      ),
      ...["1", "2", "3"].map((day) =>
        env.DB.prepare(
          `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "is_rollback", "created_at") VALUES (?, 'branch-used', '1.0.0', 'ios', 'm', '{}', ?, 0, ?)`,
        ).bind(`update-${day}`, `group-${day}`, `2026-01-0${day}T00:00:00.000Z`),
      ),
      // Two keys of one update may share an asset.
      ...["a", "b"].map((key) =>
        env.DB.prepare(
          `INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch") SELECT "id", ?, 'hash-used', 0 FROM "updates" WHERE "branch_id" = 'branch-used'`,
        ).bind(key),
      ),
    ]);

    const ids = await run(
      Effect.gen(function* () {
        const repo = yield* AssetRepo;
        return yield* repo.findUpdateIdsByHash({ hash: "hash-used", limit: 2 });
      }),
    );

    expect(ids).toStrictEqual(["update-3", "update-2"]);
  });
});
