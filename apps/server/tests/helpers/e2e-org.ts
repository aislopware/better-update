import { env } from "cloudflare:workers";

import { setupE2EWorker } from "./e2e-worker-pool";

type ProjectRole = "reporter" | "developer" | "maintainer";

const { parseCookies, post } = setupE2EWorker();

const signUp = async (name: string) => {
  const response = await post("/api/auth/sign-up/email", {
    name,
    email: `${name}@example.com`,
    password: "SecureP@ss123",
  });
  expect(response.status).toBe(200);
  const { user } = await response.json();
  return { cookie: parseCookies(response), userId: user.id as string };
};

/**
 * An organization with its owner signed in, for flows about what each role may
 * do. Memberships and roles are written to D1, because inviting and accepting
 * are not what those flows are about.
 */
export const createOrg = async (slug: string) => {
  const { cookie: signedUp } = await signUp(`${slug}-owner`);
  const created = await post(
    "/api/auth/organization/create",
    { name: slug, slug },
    { cookie: signedUp },
  );
  expect(created.status).toBe(200);
  const { id: organizationId } = await created.json();

  const activate = async (cookie: string) => {
    const response = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie },
    );
    expect(response.status).toBe(200);
    return { cookie: parseCookies(response) };
  };
  const owner = await activate(signedUp);

  const createProject = async (name: string): Promise<string> => {
    const response = await post("/api/projects", { name, slug: name }, owner);
    expect(response.status).toBe(201);
    const { id } = await response.json();
    return id;
  };

  /** Sign up a plain member; `access` is their role on one project or on all. */
  const join = async (
    name: string,
    access?: { readonly role: ProjectRole; readonly projectId?: string },
  ) => {
    const { cookie, userId } = await signUp(`${slug}-${name}`);
    const memberId = `${slug}-member-${name}`;
    await env.DB.prepare(
      `INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES (?, ?, ?, 'member', '2026-01-01T00:00:00.000Z')`,
    )
      .bind(memberId, organizationId, userId)
      .run();
    if (access?.projectId !== undefined) {
      await env.DB.prepare(
        `INSERT INTO "project_member" ("id", "organization_id", "project_id", "principal_type", "principal_id", "role") VALUES (?, ?, ?, 'member', ?, ?)`,
      )
        .bind(`${memberId}-grant`, organizationId, access.projectId, memberId, access.role)
        .run();
    } else if (access !== undefined) {
      await env.DB.prepare(
        `INSERT INTO "org_project_member" ("id", "organization_id", "principal_type", "principal_id", "role") VALUES (?, ?, 'member', ?, ?)`,
      )
        .bind(`${memberId}-grant`, organizationId, memberId, access.role)
        .run();
    }
    return activate(cookie);
  };

  return { createProject, join, organizationId, owner };
};

/** Write a published update to D1, with a launch asset so it can be republished. */
export const seedUpdate = async (update: {
  readonly id: string;
  readonly branchId: string;
  readonly groupId?: string;
  readonly platform?: "ios" | "android";
  readonly runtimeVersion?: string;
  readonly rolloutPercentage?: number;
  readonly createdAt?: string;
}) => {
  const createdAt = update.createdAt ?? "2026-01-01T00:00:00.000Z";
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at") VALUES (?, 'application/javascript', 'js', 1, ?, ?)`,
    ).bind(`asset-${update.id}`, `assets/asset-${update.id}`, createdAt),
    env.DB.prepare(
      `INSERT INTO "updates" ("id", "branch_id", "group_id", "platform", "runtime_version", "rollout_percentage", "message", "metadata_json", "created_at") VALUES (?, ?, ?, ?, ?, ?, 'seeded', '{}', ?)`,
    ).bind(
      update.id,
      update.branchId,
      update.groupId ?? `group-${update.id}`,
      update.platform ?? "ios",
      update.runtimeVersion ?? "1.0.0",
      update.rolloutPercentage ?? 100,
      createdAt,
    ),
    env.DB.prepare(
      `INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch") VALUES (?, 'bundle', ?, 1)`,
    ).bind(update.id, `asset-${update.id}`),
  ]);
};

/** The branch of this name that `createProject` made with the project. */
export const branchIdOf = async (projectId: string, name: string): Promise<string> => {
  const id = await env.DB.prepare(
    `SELECT "id" FROM "branches" WHERE "project_id" = ? AND "name" = ?`,
  )
    .bind(projectId, name)
    .first<string>("id");
  expect(id).not.toBeNull();
  return id ?? "";
};
