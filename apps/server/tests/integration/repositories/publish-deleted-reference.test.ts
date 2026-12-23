import { env } from "cloudflare:workers";
import { Effect } from "effect";

import { UpdateRepo, UpdateRepoLive } from "../../../src/repositories/updates";
import { runResultWithLayerAndEnv } from "../../helpers/runtime";

import type { Conflict } from "../../../src/errors";
import type { UpdateRepository } from "../../../src/repositories/updates";

// The publish handlers check the assets and the branch first, but a cleanup or a
// branch delete can still remove one before the insert.

const suffix = crypto.randomUUID().slice(0, 8);
const branchId = `branch-pdr-${suffix}`;
const storedHash = `pdr-stored-${suffix}`;
const deletedHash = `pdr-deleted-${suffix}`;

type InsertParams = Parameters<UpdateRepository["insert"]>[0];

const updateWith = (assetHash: string) =>
  ({
    id: crypto.randomUUID(),
    createdAt: "2026-01-01T00:00:00.000Z",
    runtimeVersion: "1.0.0",
    platform: "ios",
    message: "publish",
    metadataJson: "{}",
    extraJson: null,
    rolloutPercentage: 100,
    isRollback: false,
    signature: null,
    certificateChain: null,
    manifestBody: null,
    directiveBody: null,
    fingerprintHash: null,
    assets: [{ key: "bundle", hash: assetHash, isLaunch: true }],
  }) satisfies Partial<InsertParams>;

const failureOf = async <Success>(effect: Effect.Effect<Success, Conflict, UpdateRepo>) =>
  runResultWithLayerAndEnv(effect.pipe(Effect.flip), UpdateRepoLive, env);

const insert = async (params: {
  readonly branchId: string;
  readonly assetHash: string;
  readonly isEmbedded?: boolean;
}) =>
  failureOf(
    UpdateRepo.use((repo) =>
      repo.insert({
        ...updateWith(params.assetHash),
        branchId: params.branchId,
        groupId: `group-pdr-${suffix}`,
        gitCommit: null,
        gitDirty: false,
        isEmbedded: params.isEmbedded ?? false,
      }),
    ),
  );

const countUpdates = async () =>
  env.DB.prepare(`SELECT COUNT(*) AS total FROM "updates"`).first<number>("total");

const REFUSED = {
  _tag: "Success",
  success: {
    _tag: "Conflict",
    message:
      "An asset or the branch of this update was deleted while it was being published. Publish again.",
  },
};

describe("publishing with a reference that was just deleted", () => {
  beforeAll(async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Org', ?, '2020-01-01')`,
      ).bind(`org-pdr-${suffix}`, `pdr-org-${suffix}`),
      env.DB.prepare(
        `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Project', ?, '2020-01-01T00:00:00.000Z')`,
      ).bind(`proj-pdr-${suffix}`, `org-pdr-${suffix}`, `pdr-app-${suffix}`),
      env.DB.prepare(
        `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, 'main', '2020-01-01T00:00:00.000Z')`,
      ).bind(branchId, `proj-pdr-${suffix}`),
      env.DB.prepare(
        `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at") VALUES (?, 'application/javascript', 'js', 1, ?, '2020-01-01T00:00:00.000Z')`,
      ).bind(storedHash, `assets/${storedHash}`),
    ]);
  });

  it("refuses a create whose asset is gone and stores nothing", async () => {
    await expect(insert({ branchId, assetHash: deletedHash })).resolves.toMatchObject(REFUSED);
    await expect(countUpdates()).resolves.toBe(0);
  });

  it("refuses an embedded baseline whose asset is gone and stores nothing", async () => {
    await expect(
      insert({ branchId, assetHash: deletedHash, isEmbedded: true }),
    ).resolves.toMatchObject(REFUSED);
    await expect(countUpdates()).resolves.toBe(0);
  });

  it("refuses a create whose branch is gone", async () => {
    await expect(
      insert({ branchId: `branch-pdr-gone-${suffix}`, assetHash: storedHash }),
    ).resolves.toMatchObject(REFUSED);
    await expect(countUpdates()).resolves.toBe(0);
  });

  it("refuses a whole republish when one asset is gone", async () => {
    await expect(
      failureOf(
        UpdateRepo.use((repo) =>
          repo.insertBatch({
            branchId,
            groupId: `group-pdr-${suffix}`,
            updates: [updateWith(storedHash), updateWith(deletedHash)],
          }),
        ),
      ),
    ).resolves.toMatchObject(REFUSED);
    await expect(countUpdates()).resolves.toBe(0);
  });
});
