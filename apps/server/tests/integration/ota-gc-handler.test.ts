import { env } from "cloudflare:workers";

import { handleOtaGc } from "../../src/handlers/ota-gc";

// The scheduled handler around the reaper; the reaper itself is covered in
// ota-gc.test.ts.

const suffix = crypto.randomUUID().slice(0, 8);
const projectId = `proj-gch-${suffix}`;

const bucketStub: Pick<R2Bucket, "delete" | "list"> = {
  list: async () => {
    throw new Error("R2 unavailable");
  },
  // A native method rejects the proxy as its `this`.
  delete: async (keys) => env.ASSETS_BUCKET.delete(keys),
};

// D1 refuses the statements that match `isRefused`, and R2 cannot list by
// default, so the project then fails in the patch reap.
const failingEnv = (
  isRefused: (sql: string) => boolean,
  assetsBucket: Partial<typeof bucketStub> = bucketStub,
): Env => ({
  ...env,
  DB: new Proxy(env.DB, {
    get: (database, databaseKey) =>
      databaseKey === "withSession"
        ? (constraint?: D1SessionBookmark) => {
            const session = database.withSession(constraint);
            return {
              prepare: (sql: string) => {
                if (isRefused(sql)) {
                  throw new Error("D1 unavailable");
                }
                return session.prepare(sql);
              },
              batch: async (statements: D1PreparedStatement[]) => session.batch(statements),
              getBookmark: () => session.getBookmark(),
            };
          }
        : Reflect.get(database, databaseKey),
  }),
  ASSETS_BUCKET: new Proxy(env.ASSETS_BUCKET, {
    get: (bucket, bucketKey) =>
      Reflect.get(Reflect.has(assetsBucket, bucketKey) ? assetsBucket : bucket, bucketKey),
  }),
});

describe("OTA GC handler", () => {
  beforeAll(async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Org', ?, '2020-01-01')`,
      ).bind(`org-gch-${suffix}`, `gch-org-${suffix}`),
      env.DB.prepare(
        `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Project', ?, '2020-01-01T00:00:00.000Z')`,
      ).bind(projectId, `org-gch-${suffix}`, `gch-app-${suffix}`),
    ]);
  });

  const warningsOf = async (...failures: Parameters<typeof failingEnv>) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => {
      warn.mockRestore();
    });
    await handleOtaGc(failingEnv(...failures));
    return warn.mock.calls.map(([line]): unknown => JSON.parse(String(line)));
  };

  const summary = {
    timestamp: expect.any(String),
    logLevel: "WARN",
    message: "OTA GC cleanup complete",
    updatesDeleted: 0,
    assetsDeleted: 0,
    patchesDeleted: 0,
    projectsProcessed: 1,
    projectListFailed: false,
    patchProjectsFailed: 1,
  };

  it("warns, counting a project that fails in both reaps once per reap", async () => {
    await expect(warningsOf((sql) => sql.includes(`from "updates"`))).resolves.toStrictEqual([
      { ...summary, updateProjectsFailed: 1, assetSweepFailed: false },
    ]);
  });

  it("goes on to the projects when the asset sweep fails", async () => {
    await expect(warningsOf((sql) => sql.includes(`delete from "assets"`))).resolves.toStrictEqual([
      { ...summary, updateProjectsFailed: 0, assetSweepFailed: true },
    ]);
  });

  it("still collects unlinked assets when the projects use up the D1 queries", async () => {
    const r2Key = `assets/gch-${suffix}`;
    await env.DB.prepare(
      `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at") VALUES (?, 'image/png', 'png', 1, ?, '2020-01-01T00:00:00.000Z')`,
    )
      .bind(`gch-${suffix}`, r2Key)
      .run();
    await env.ASSETS_BUCKET.put(r2Key, "x");

    // Over D1's limit per invocation, every later statement is refused as well.
    const spent = { queries: false };
    await expect(
      warningsOf((sql) => {
        spent.queries ||= sql.includes(`from "updates"`);
        return spent.queries;
      }),
    ).resolves.toStrictEqual([
      { ...summary, assetsDeleted: 1, updateProjectsFailed: 1, assetSweepFailed: false },
    ]);

    await expect(
      env.DB.prepare(`SELECT "hash" FROM "assets" WHERE "hash" = ?`).bind(`gch-${suffix}`).first(),
    ).resolves.toBeNull();
    await expect(env.ASSETS_BUCKET.head(r2Key)).resolves.toBeNull();
  });

  it("sweeps a project's patches before the updates of the next one use up the D1 queries", async () => {
    const secondProjectId = `proj-gch2-${suffix}`;
    await env.DB.prepare(
      `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Second', ?, '2020-01-01T00:00:00.000Z')`,
    )
      .bind(secondProjectId, `org-gch-${suffix}`, `gch-second-${suffix}`)
      .run();

    // One patch per project, past the retention, and an instance whose D1 queries
    // are gone by the second project.
    const deleted: string[] = [];
    let updateReaps = 0;
    const [warning] = await warningsOf(
      (sql) => {
        updateReaps += sql.includes(`"updates"`) && sql.includes(`"created_at" <`) ? 1 : 0;
        return updateReaps > 1;
      },
      {
        list: async (options) =>
          ({
            objects: [
              { key: `${options?.prefix ?? ""}1.0.0/ios/a__b.bsdiff`, uploaded: new Date(0) },
            ],
            truncated: false,
          }) as unknown as R2Objects,
        delete: async (keys) => {
          deleted.push(...[keys].flat());
        },
      },
    );

    expect(deleted).toHaveLength(1);
    expect(warning).toMatchObject({
      patchesDeleted: 1,
      projectsProcessed: 2,
      updateProjectsFailed: 1,
      patchProjectsFailed: 1,
    });
  });

  it("still reports the asset sweep when the projects cannot be listed", async () => {
    await expect(warningsOf((sql) => sql.includes(`from "projects"`))).resolves.toStrictEqual([
      {
        ...summary,
        projectsProcessed: 0,
        projectListFailed: true,
        updateProjectsFailed: 0,
        patchProjectsFailed: 0,
        assetSweepFailed: false,
      },
    ]);
  });
});
