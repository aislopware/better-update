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

const poll = async (forProject = projectId, workerEnv: Env = env): Promise<Response> => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    incomingRequest(`${BASE}/manifest/${forProject}`, {
      headers: {
        "expo-protocol-version": "1",
        "expo-platform": "ios",
        "expo-runtime-version": "1.0.0",
        "expo-channel-name": "production",
        accept: "multipart/mixed",
      },
    }),
    workerEnv,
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

const insertUpdate = async (id = updateId, branch = branchId) =>
  exec(
    `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "rollout_percentage", "is_rollback", "manifest_body", "created_at") VALUES (?, ?, '1.0.0', 'ios', 'm', '{}', ?, 100, 0, ?, '2026-02-01T00:00:00.000Z')`,
    id,
    branch,
    `group-${id}`,
    JSON.stringify({
      id,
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

describe("caching across a re-created channel", () => {
  const recreatedProject = `nu-re-${suffix}`;
  const recreatedBranch = `branch-nu-re-${suffix}`;
  const recreatedUpdate = crypto.randomUUID();
  const insertChannel = async (id: string) =>
    exec(
      `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "branch_mapping_json", "cache_version", "is_paused", "created_at") VALUES (?, ?, 'production', ?, NULL, 0, 0, '2026-01-01T00:00:00Z')`,
      id,
      recreatedProject,
      recreatedBranch,
    );

  beforeAll(async () => {
    await exec(
      `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "scope_key", "created_at") VALUES (?, ?, 'NU re', ?, 'https://nu-re.example', '2026-01-01T00:00:00Z')`,
      recreatedProject,
      `org-${projectId}`,
      `slug-${recreatedProject}`,
    );
    await exec(
      `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, 'main', '2026-01-01T00:00:00Z')`,
      recreatedBranch,
      recreatedProject,
    );
    await insertChannel(`chan-a-${suffix}`);
  });

  it("does not answer a same-named successor channel from its predecessor's entry", async () => {
    const before = await poll(recreatedProject);
    expect(before.status).toBe(204);

    // Delete the channel, publish while nothing references the branch (no
    // cache_version bump anywhere), then re-create it: version 0 again.
    await exec(`DELETE FROM "channels" WHERE "id" = ?`, `chan-a-${suffix}`);
    await insertUpdate(recreatedUpdate, recreatedBranch);
    await insertChannel(`chan-b-${suffix}`);

    const after = await poll(recreatedProject);
    expect(after.status).toBe(200);
    await expect(after.text()).resolves.toContain(recreatedUpdate);
  });
});

// A rollback or delete must reach the next poll even with read replication on.
// The handler reads the nearest replica only while the replica clock (stamped
// on the primary every minute) is recent, else it re-reads on the primary.
describe("D1 session of the manifest route", () => {
  const recordSessions = () => {
    const constraints: string[] = [];
    const recordingDb = new Proxy(env.DB, {
      get: (target, property) => {
        if (property === "withSession") {
          return (constraint: string) => {
            constraints.push(constraint);
            return target.withSession(constraint);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { constraints, workerEnv: { ...env, DB: recordingDb } };
  };

  const setHeartbeat = async (beatAt: number) =>
    exec(`UPDATE "replica_heartbeat" SET "beat_at" = ? WHERE "id" = 1`, beatAt);

  afterEach(async () => setHeartbeat(0));

  it("falls back to the primary while the replica clock is stale", async () => {
    await setHeartbeat(0);
    const { constraints, workerEnv } = recordSessions();

    const response = await poll(projectId, workerEnv);

    expect(response.status).toBe(200);
    // Router session, then the handler's replica attempt and its primary re-read.
    expect(constraints).toStrictEqual(["first-primary", "first-unconstrained", "first-primary"]);
  });

  it("answers from the replica session while the replica clock is recent", async () => {
    await setHeartbeat(Date.now());
    const { constraints, workerEnv } = recordSessions();

    const response = await poll(projectId, workerEnv);

    expect(response.status).toBe(200);
    expect(constraints).toStrictEqual(["first-primary", "first-unconstrained"]);
  });
});
