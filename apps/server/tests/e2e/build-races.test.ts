import { env } from "cloudflare:workers";

import { handleBuildGc } from "../../src/handlers/build-gc";
import { callWith, interleave, withFailing, withLostReply } from "../helpers/binding-faults";
import { branchIdOf, createOrg, seedUpdate } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, post } = setupE2EWorker();

const artifact = { sha256: "a".repeat(64), byteSize: 4 };
const signature = `${"A".repeat(86)}==`;

// What happens to a build's rows and files when a request runs next to another
// one, stops halfway, or is sent again.
describe("builds while something else changes", () => {
  let org: Awaited<ReturnType<typeof createOrg>>;
  let auth: { cookie: string };
  let projectId: string;

  beforeAll(async () => {
    org = await createOrg("build-races");
    auth = org.owner;
    projectId = await org.createProject("build-races-app");
  });

  const reserveBuild = async (overrides: object = {}) => {
    const response = await post(
      "/api/builds",
      {
        projectId,
        platform: "macos",
        distribution: "developer-id",
        artifactFormat: "zip",
        appVersion: "1.0.0",
        buildNumber: "42",
        bundleId: "com.example.desktop",
        ...artifact,
        ...overrides,
      },
      auth,
    );
    expect(response.status).toBe(201);
    const { id } = await response.json<{ id: string }>();
    const reservation = await env.BUILD_RESERVATIONS.get<{ r2Key: string }>(id, "json");
    const key = reservation?.r2Key ?? "";
    await env.BUILD_BUCKET.put(key, "data");
    return { id, key };
  };

  const complete = async (id: string) => post(`/api/builds/${id}/complete`, artifact, auth);

  const storeBuild = async (overrides?: object) => {
    const build = await reserveBuild(overrides);
    const completed = await complete(build.id);
    expect(completed.status).toBe(200);
    return build;
  };

  const release = async (buildId: string) =>
    post(
      `/api/projects/${projectId}/desktop-releases`,
      { buildId, channel: "stable", sha512: signature, sparkleEdSignature: signature },
      auth,
    );

  const isStored = async (key: string) => {
    const object = await env.BUILD_BUCKET.head(key);
    return object !== null;
  };

  const count = async (table: string, column: string, value: string) =>
    env.DB.prepare(`SELECT count(*) AS "count" FROM "${table}" WHERE "${column}" = ?`)
      .bind(value)
      .first<number>("count");

  describe("the cleanup of old builds", () => {
    const storeOldBuild = async () => {
      const build = await storeBuild();
      await env.DB.prepare(
        `UPDATE "builds" SET "profile" = 'development', "created_at" = '2020-01-01T00:00:00.000Z' WHERE "id" = ?`,
      )
        .bind(build.id)
        .run();
      return build;
    };

    it("keeps the archive of a build released right before it is claimed", async () => {
      const build = await storeOldBuild();
      const [, released] = await interleave(
        callWith('delete from "build_artifacts"'),
        async () => handleBuildGc(env),
        async () => release(build.id),
      );
      expect(released.status).toBe(201);
      await expect(isStored(build.key)).resolves.toBe(true);
      await expect(count("build_artifacts", "build_id", build.id)).resolves.toBe(1);
    });

    it("lets nobody release a build whose archive it is deleting", async () => {
      const build = await storeOldBuild();
      const [, released] = await interleave(
        callWith("r2 delete"),
        async () => handleBuildGc(env),
        async () => release(build.id),
      );
      expect(released.status).toBe(400);
      await expect(isStored(build.key)).resolves.toBe(false);
    });

    it("refuses a release whose build it cleans up before the release is stored", async () => {
      const build = await storeOldBuild();
      const [released] = await interleave(
        callWith('insert into "desktop_releases"'),
        async () => release(build.id),
        async () => handleBuildGc(env),
      );
      expect(released.status).toBe(404);
      await expect(count("desktop_releases", "build_id", build.id)).resolves.toBe(0);
    });
  });

  describe("deleting a build", () => {
    it("can be finished after its files could not be deleted", async () => {
      const build = await storeBuild();
      const remove = async () => del(`/api/builds/${build.id}`, auth);
      const first = await withFailing(callWith("r2 delete"), remove);
      expect(first.status).toBe(500);

      const second = await remove();
      expect(second.status).toBe(200);
      await expect(isStored(build.key)).resolves.toBe(false);
      await expect(count("builds", "id", build.id)).resolves.toBe(0);
    });

    it("stops a repeated completion that already read its reservation", async () => {
      const build = await reserveBuild();
      const first = await withFailing(callWith(`kv delete ${build.id}`), async () =>
        complete(build.id),
      );
      expect(first.status).toBe(500);

      const [again, deleted] = await interleave(
        callWith('insert into "builds"'),
        async () => complete(build.id),
        async () => del(`/api/builds/${build.id}`, auth),
      );
      expect(deleted.status).toBe(200);
      await expect(isStored(build.key)).resolves.toBe(false);
      expect(again.status).toBe(404);
      await expect(count("builds", "id", build.id)).resolves.toBe(0);
      await expect(count("build_artifacts", "build_id", build.id)).resolves.toBe(0);
    });

    it("is recorded once when its answer is lost", async () => {
      const build = await storeBuild();
      const remove = async () => del(`/api/builds/${build.id}`, auth);
      const first = await withLostReply(callWith('delete from "builds"'), remove);
      expect(first.status).toBe(500);
      const second = await remove();
      expect(second.status).toBe(404);
      const { results } = await env.DB.prepare(
        `SELECT "actor_email" FROM "audit_logs" WHERE "action" = 'build.delete' AND "resource_id" = ?`,
      )
        .bind(build.id)
        .all();
      expect(results).toStrictEqual([{ actor_email: "build-races-owner@example.com" }]);
    });

    it("stops an unfinished completion from storing it again", async () => {
      const build = await reserveBuild();
      const first = await withFailing(callWith(`kv delete ${build.id}`), async () =>
        complete(build.id),
      );
      expect(first.status).toBe(500);
      const deleted = await del(`/api/builds/${build.id}`, auth);
      expect(deleted.status).toBe(200);

      const again = await complete(build.id);
      expect(again.status).toBe(404);
      await expect(count("builds", "id", build.id)).resolves.toBe(0);
    });
  });

  // Attachments of a build or update that share the reserve, upload, complete flow.
  describe.each([
    {
      name: "install artifact",
      store: async () => {
        const build = await storeBuild({
          platform: "android",
          distribution: "play-store",
          artifactFormat: "aab",
        });
        return { path: `/api/builds/${build.id}`, id: build.id };
      },
      reservePath: "install-artifact",
      body: artifact,
      reservationOf: (id: string) => `install:${id}`,
      insert: 'insert into "build_install_artifacts"',
    },
    {
      name: "debug artifact",
      store: async () => {
        const build = await storeBuild();
        return { path: `/api/builds/${build.id}`, id: build.id };
      },
      reservePath: "debug-artifacts",
      body: { ...artifact, type: "dsym" },
      reservationOf: (id: string) => `debug:${id}:dsym`,
      insert: 'insert into "build_debug_artifacts"',
    },
    {
      name: "sourcemap",
      store: async () => {
        const id = crypto.randomUUID();
        await seedUpdate({ id, branchId: await branchIdOf(projectId, "preview") });
        return { path: `/api/updates/${id}`, id };
      },
      reservePath: "sourcemap",
      body: artifact,
      reservationOf: (id: string) => `sourcemap:${id}`,
      insert: 'insert into "update_sourcemaps"',
    },
  ])("completing a $name", ({ store, reservePath, body, reservationOf, insert }) => {
    const reserve = async () => {
      const owner = await store();
      const response = await post(`${owner.path}/${reservePath}`, body, auth);
      expect(response.status).toBe(201);
      return {
        ...owner,
        finish: async (payload: object = body) =>
          post(`${owner.path}/${reservePath}/complete`, payload, auth),
      };
    };

    it("again answers with what is stored", async () => {
      const { finish } = await reserve();
      const first = await finish();
      expect(first.status).toBe(200);
      const stored = await first.json();

      const second = await finish();
      expect(second.status).toBe(200);
      await expect(second.json()).resolves.toStrictEqual(stored);

      const other = await finish({ ...body, byteSize: artifact.byteSize + 1 });
      expect(other.status).toBe(404);
    });

    it("can be finished after its last step failed", async () => {
      const { finish, id } = await reserve();
      const first = await withFailing(callWith(`kv delete ${reservationOf(id)}`), finish);
      expect(first.status).toBe(500);
      const second = await finish();
      expect(second.status).toBe(200);
      await expect(env.BUILD_RESERVATIONS.get(reservationOf(id))).resolves.toBeNull();
    });

    it("answers 404 when what it belongs to is deleted meanwhile", async () => {
      const { finish, path, id } = await reserve();
      const [completed, deleted] = await interleave(callWith(insert), finish, async () =>
        path.startsWith("/api/updates")
          ? del(`/api/updates/group-${id}`, auth)
          : del(`/api/builds/${id}`, auth),
      );
      expect(deleted.status).toBe(200);
      expect(completed.status).toBe(404);
    });
  });

  it("answers 409 to the slower of two first releases of a build to a channel", async () => {
    const build = await storeBuild();
    const [slower, faster] = await interleave(
      callWith('insert into "desktop_releases"'),
      async () => release(build.id),
      async () => release(build.id),
    );
    expect(faster.status).toBe(201);
    expect(slower.status).toBe(409);
  });

  it("answers 404 when the project is deleted before the build is stored", async () => {
    const shortLived = await org.createProject("build-races-short");
    const build = await reserveBuild({ projectId: shortLived });
    const [completed, deleted] = await interleave(
      callWith('insert into "builds"'),
      async () => complete(build.id),
      async () => del(`/api/projects/${shortLived}`, auth),
    );
    expect(deleted.status).toBe(200);
    expect(completed.status).toBe(404);
  });
});
