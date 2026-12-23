import { env } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, parseCookies, post } = setupE2EWorker();

// What an update keeps in R2 has to go when the update does: its sourcemap is
// named only by a row that cascades away, its assets may be shared.

describe("Storage of deleted updates", () => {
  const branchId = "delete-storage-branch";
  const first = "delete-storage-1";
  const second = "delete-storage-2";
  const updates = [first, second];
  let cookies: string;

  const sourcemapKey = (updateId: string) => `sourcemaps/org/project/${updateId}.map`;

  beforeAll(async () => {
    const user = await post("/api/auth/sign-up/email", {
      name: "Delete Storage User",
      email: "delete-storage-e2e@example.com",
      password: "SecureP@ss123",
    });
    cookies = parseCookies(user);
    const organization = await post(
      "/api/auth/organization/create",
      { name: "Delete Storage Org", slug: "delete-storage-org" },
      { cookie: cookies },
    );
    const { id: organizationId } = await organization.json();
    const active = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookies },
    );
    cookies = parseCookies(active) || cookies;
    const project = await post(
      "/api/projects",
      { name: "Delete Storage Project", slug: "delete-storage" },
      { cookie: cookies },
    );
    expect(project.status).toBe(201);
    const { id: projectId } = await project.json();

    await env.DB.prepare(
      `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, 'feature', '2026-01-01T00:00:00.000Z')`,
    )
      .bind(branchId, projectId)
      .run();
    // Each update has an asset of its own; both use "shared".
    const assets = [...updates, "shared"];
    await env.DB.batch(
      assets.map((name) =>
        env.DB.prepare(
          `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at") VALUES (?, 'image/png', 'png', 1, ?, '2026-01-01T00:00:00.000Z')`,
        ).bind(name, `assets/${name}`),
      ),
    );
    await env.DB.batch(
      updates.flatMap((updateId) => [
        env.DB.prepare(
          `INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "created_at") VALUES (?, ?, '1.0.0', 'ios', 'update', '{}', ?, '2026-01-01T00:00:00.000Z')`,
        ).bind(updateId, branchId, `group-${updateId}`),
        env.DB.prepare(
          `INSERT INTO "update_sourcemaps" ("update_id", "r2_key", "byte_size", "sha256") VALUES (?, ?, 1, 'sha')`,
        ).bind(updateId, sourcemapKey(updateId)),
        ...[updateId, "shared"].map((hash) =>
          env.DB.prepare(
            `INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash") VALUES (?, ?, ?)`,
          ).bind(updateId, hash, hash),
        ),
      ]),
    );
    await Promise.all([
      ...assets.map(async (name) => env.ASSETS_BUCKET.put(`assets/${name}`, "x")),
      ...updates.map(async (updateId) => env.BUILD_BUCKET.put(sourcemapKey(updateId), "x")),
    ]);
  });

  it("deletes a group's sourcemap and its unshared asset", async () => {
    const response = await del(`/api/updates/group-${first}`, { cookie: cookies });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ deleted: 1 });

    await expect(env.BUILD_BUCKET.head(sourcemapKey(first))).resolves.toBeNull();
    await expect(env.ASSETS_BUCKET.head(`assets/${first}`)).resolves.toBeNull();
    await expect(env.ASSETS_BUCKET.head("assets/shared")).resolves.not.toBeNull();
    await expect(env.BUILD_BUCKET.head(sourcemapKey(second))).resolves.not.toBeNull();
  });

  it("deletes the sourcemaps of a branch's updates with the branch", async () => {
    const response = await del(`/api/branches/${branchId}`, { cookie: cookies });
    expect(response.status).toBe(200);

    await expect(env.BUILD_BUCKET.head(sourcemapKey(second))).resolves.toBeNull();
  });
});
