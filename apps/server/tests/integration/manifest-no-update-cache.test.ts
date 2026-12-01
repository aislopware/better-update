import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";

import worker from "../../src";
import { incomingRequest } from "../helpers/incoming-request";

// A device on a runtime with nothing published polls like any other. The
// "nothing published" answer is cached under the channel's cache_version, so
// later polls skip the candidate query, and a publish (which bumps
// cache_version) is still seen on the next poll.

const BASE = "http://localhost";
const suffix = crypto.randomUUID().slice(0, 8);
const projectId = `nu-${suffix}`;
const branchId = `branch-nu-${suffix}`;
const updateId = crypto.randomUUID();

const poll = async (): Promise<Response> => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    incomingRequest(`${BASE}/manifest/${projectId}`, {
      headers: {
        "expo-protocol-version": "1",
        "expo-platform": "ios",
        "expo-runtime-version": "1.0.0",
        "expo-channel-name": "production",
        accept: "multipart/mixed",
      },
    }),
    env,
    ctx,
  );
  // Let the background cache write land before the next poll.
  await waitOnExecutionContext(ctx);
  return response;
};

const exec = async (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .run();

beforeAll(async () => {
  await exec(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'NU Org', ?, '2026-01-01T00:00:00Z')`,
    `org-${projectId}`,
    `org-${projectId}`,
  );
  await exec(
    `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "scope_key", "created_at") VALUES (?, ?, 'NU', ?, 'https://nu.example', '2026-01-01T00:00:00Z')`,
    projectId,
    `org-${projectId}`,
    `slug-${projectId}`,
  );
  await exec(
    `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, 'main', '2026-01-01T00:00:00Z')`,
    branchId,
    projectId,
  );
  await exec(
    `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "branch_mapping_json", "cache_version", "is_paused", "created_at") VALUES (?, ?, 'production', ?, NULL, 0, 0, '2026-01-01T00:00:00Z')`,
    `chan-${projectId}`,
    projectId,
    branchId,
  );
});

const insertUpdate = async () =>
  exec(
    `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "rollout_percentage", "is_rollback", "manifest_body", "created_at") VALUES (?, ?, '1.0.0', 'ios', 'm', '{}', ?, 100, 0, ?, '2026-02-01T00:00:00.000Z')`,
    updateId,
    branchId,
    `group-${updateId}`,
    JSON.stringify({
      id: updateId,
      createdAt: "2026-02-01T00:00:00.000Z",
      runtimeVersion: "1.0.0",
      launchAsset: { key: "bundle", contentType: "application/javascript", url: `${BASE}/x` },
      assets: [],
      metadata: {},
      extra: {},
    }),
  );

describe("caching the no-update answer", () => {
  it("answers later polls from the cache until cache_version moves", async () => {
    const first = await poll();
    expect(first.status).toBe(204);

    // A row written WITHOUT the cache_version bump a real publish makes: a poll
    // answered from the cached no-update entry cannot see it...
    await insertUpdate();
    const cachedPoll = await poll();
    expect(cachedPoll.status).toBe(204);

    // ...and the bump every publish makes is enough to surface it.
    await exec(`UPDATE "channels" SET "cache_version" = 1 WHERE "id" = ?`, `chan-${projectId}`);
    const published = await poll();
    expect(published.status).toBe(200);
    await expect(published.text()).resolves.toContain(updateId);
  });
});
