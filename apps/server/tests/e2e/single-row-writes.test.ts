import { env } from "cloudflare:workers";

import { credentialEnvelope } from "../helpers/credential-envelope";
import { createOrg, seedUpdate } from "../helpers/e2e-org";
import { setupE2EWorker, statusOf } from "../helpers/e2e-worker-pool";

// Every check here has a second row beside the one it writes: a variable, a
// person or a robot that must come out of the request as it went in.

const { del, get, patch, post, put } = setupE2EWorker();

type Actor = Awaited<ReturnType<typeof createOrg>>["owner"];

/** Mark the session as just verified with a passkey, as `env-vars-flow.test.ts` does. */
const stepUp = async (actor: Actor) => {
  const response = await get("/api/auth/get-session", actor);
  const { session, user } = await response.json<{
    session: { id: string };
    user: { id: string };
  }>();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO "passkey_step_up" ("session_id", "user_id", "verified_at") VALUES (?, ?, ?)`,
  )
    .bind(session.id, user.id, new Date().toISOString())
    .run();
  return actor;
};

const createVariable = async (actor: Actor, projectId: string, key: string) => {
  const value = credentialEnvelope();
  const response = await post(
    "/api/env-vars",
    { scope: "project", projectId, environment: "production", key, visibility: "sensitive", value },
    actor,
  );
  expect(response.status).toBe(201);
  const { currentRevisionId, id } = await response.json<{
    currentRevisionId: string;
    id: string;
  }>();
  return { currentRevisionId, id };
};

const currentRevisions = async (organizationId: string) => {
  const { results } = await env.DB.prepare(
    `SELECT "id", "current_revision_id" AS "revision" FROM "env_vars" WHERE "organization_id" = ?`,
  )
    .bind(organizationId)
    .all<{ id: string; revision: string }>();
  return Object.fromEntries(results.map(({ id, revision }) => [id, revision]));
};

describe("environment variables", () => {
  const setup = async (slug: string) => {
    const org = await createOrg(slug);
    const owner = await stepUp(org.owner);
    const projectId = await org.createProject("app");
    const other = await org.createProject("other");
    const first = await createVariable(owner, projectId, "FIRST");
    const second = await createVariable(owner, projectId, "SECOND");
    return { ...org, first, other, owner, projectId, second };
  };

  it("a rollback moves one variable and no other", async () => {
    const { first, organizationId, owner, second } = await setup("row-rollback");
    const updated = await patch(
      `/api/env-vars/${first.id}`,
      { value: credentialEnvelope() },
      owner,
    );
    expect(updated.status).toBe(200);
    const rolledBack = await post(
      `/api/env-vars/${first.id}/rollback`,
      { toRevisionId: first.currentRevisionId },
      owner,
    );
    expect(rolledBack.status).toBe(200);
    await expect(currentRevisions(organizationId)).resolves.toStrictEqual({
      [first.id]: first.currentRevisionId,
      [second.id]: second.currentRevisionId,
    });
  });

  it.each([
    ["a reporter of the project", "reporter", "projectId"],
    ["a developer of another project", "developer", "other"],
  ] as const)("%s reads no history and changes nothing", async (_name, role, scope) => {
    const org = await setup(`row-${role}`);
    const actor = await stepUp(await org.join("outsider", { role, projectId: org[scope] }));
    const target = `/api/env-vars/${org.first.id}`;
    const before = await currentRevisions(org.organizationId);
    const answers = [
      await get(`${target}/revisions`, actor),
      await get(`${target}/value`, actor),
      await patch(target, { value: credentialEnvelope() }, actor),
      await post(`${target}/rollback`, { toRevisionId: org.first.currentRevisionId }, actor),
      await del(target, actor),
    ];
    expect(answers.map(({ status }) => status)).toStrictEqual([403, 403, 403, 403, 403]);
    await expect(currentRevisions(org.organizationId)).resolves.toStrictEqual(before);
  });

  it("one person's passkey check opens nothing for the next", async () => {
    const { first, join, organizationId } = await setup("row-step-up");
    const maintainer = await join("max", { role: "maintainer" });
    const before = await currentRevisions(organizationId);
    const response = await patch(
      `/api/env-vars/${first.id}`,
      { value: credentialEnvelope() },
      maintainer,
    );
    expect(response.status).toBe(403);
    await expect(currentRevisions(organizationId)).resolves.toStrictEqual(before);
  });

  it("a value sealed for an earlier vault key is refused, one by one or in bulk", async () => {
    const { organizationId, owner, projectId } = await setup("row-stale");
    await env.DB.prepare(
      `INSERT INTO "org_vaults" ("organization_id", "vault_version", "env_vault_version", "env_vault_cutover_at") VALUES (?, 1, 2, '2026-01-01T00:00:00.000Z')`,
    )
      .bind(organizationId)
      .run();
    const value = { ...credentialEnvelope(), vaultKind: "env" };
    const before = await currentRevisions(organizationId);
    const project = { scope: "project", projectId };
    const entry = { environment: "production", key: "STALE", visibility: "sensitive", value };
    const created = await post("/api/env-vars", { ...project, ...entry }, owner);
    const imported = await post(
      "/api/env-vars/bulk-import",
      { ...project, entries: [entry] },
      owner,
    );
    expect([created.status, imported.status]).toStrictEqual([409, 409]);
    await expect(currentRevisions(organizationId)).resolves.toStrictEqual(before);
  });
});

describe("people", () => {
  const roles = async (organizationId: string) => {
    const { results } = await env.DB.prepare(
      `SELECT "principal_id" AS "id", "role" FROM "project_member" WHERE "organization_id" = ? ORDER BY "principal_id"`,
    )
      .bind(organizationId)
      .all<{ id: string; role: string }>();
    return results.map(({ id, role }) => [id, role]);
  };

  it("changing or removing one project member leaves the others", async () => {
    const { createProject, join, organizationId, owner } = await createOrg("row-people");
    const projectId = await createProject("app");
    await join("ann", { role: "developer", projectId });
    await join("bob", { role: "developer", projectId });
    const [ann, bob] = ["row-people-member-ann", "row-people-member-bob"];
    const target = `/api/projects/${projectId}/members/${ann}`;

    const changed = await patch(target, { principalType: "member", role: "reporter" }, owner);
    expect(changed.status).toBe(200);
    await expect(roles(organizationId)).resolves.toStrictEqual(
      expect.arrayContaining([
        [ann, "reporter"],
        [bob, "developer"],
      ]),
    );
    const removed = await del(`${target}?principalType=member`, owner);
    expect(removed.status).toBe(200);
    const left = await roles(organizationId);
    expect(left).toContainEqual([bob, "developer"]);
    expect(left).not.toContainEqual([ann, "reporter"]);
  });

  it("a member of another organization cannot be added to a project", async () => {
    const ours = await createOrg("row-ours");
    const theirs = await createOrg("row-theirs");
    const projectId = await ours.createProject("app");
    await theirs.join("ann");
    const response = await post(
      `/api/projects/${projectId}/members`,
      { principalType: "member", principalId: "row-theirs-member-ann", role: "maintainer" },
      ours.owner,
    );
    expect(response.status).toBe(404);
  });

  it("a maintainer manages people in their project only, and removes nobody from the organization", async () => {
    const { createProject, join, organizationId } = await createOrg("row-maintainer");
    const projectId = await createProject("app");
    const other = await createProject("other");
    await join("ann", { role: "developer", projectId: other });
    const maintainer = await join("max", { role: "maintainer", projectId });
    const developer = await join("dev", { role: "developer", projectId });
    const ann = "row-maintainer-member-ann";
    const before = await roles(organizationId);
    const answers = [
      await patch(
        `/api/projects/${other}/members/${ann}`,
        { principalType: "member", role: "reporter" },
        maintainer,
      ),
      await del(`/api/projects/${other}/members/${ann}?principalType=member`, maintainer),
      await post(
        `/api/projects/${projectId}/members`,
        { principalType: "member", principalId: ann, role: "maintainer" },
        developer,
      ),
      await del(`/api/members/${ann}`, maintainer),
      await patch(`/api/members/${ann}`, { role: "admin" }, maintainer),
    ];
    expect(answers.map(({ status }) => status)).toStrictEqual([403, 403, 403, 403, 403]);
    await expect(roles(organizationId)).resolves.toStrictEqual(before);
  });

  it("promoting one member promotes nobody else, and the owner stays owner", async () => {
    const { join, organizationId, owner } = await createOrg("row-promote");
    await join("ann");
    await join("bob");
    const memberRoles = async () => {
      const { results } = await env.DB.prepare(
        `SELECT "id", "role" FROM "member" WHERE "organization_id" = ?`,
      )
        .bind(organizationId)
        .all<{ id: string; role: string }>();
      return new Map(results.map(({ id, role }) => [id, role]));
    };
    const ownerId = [...(await memberRoles())].find(([, role]) => role === "owner")?.[0] ?? "";

    const promoted = await patch("/api/members/row-promote-member-ann", { role: "admin" }, owner);
    expect(promoted.status).toBe(200);
    const demoted = await patch(`/api/members/${ownerId}`, { role: "member" }, owner);
    expect(demoted.status).toBe(409);
    await expect(memberRoles()).resolves.toStrictEqual(
      new Map([
        [ownerId, "owner"],
        ["row-promote-member-ann", "admin"],
        ["row-promote-member-bob", "member"],
      ]),
    );
  });
});

describe("robots", () => {
  it("renaming one robot leaves the next, and a maintainer lists only their project's", async () => {
    const { createProject, join, organizationId, owner } = await createOrg("row-robots");
    const projectId = await createProject("app");
    const other = await createProject("other");
    const createRobot = async (name: string, project: string) => {
      const response = await post(
        "/api/robot-accounts",
        {
          name,
          projectId: project,
          role: "developer",
          publicKey: `age1${crypto.randomUUID()}`,
          fingerprint: `SHA256:${crypto.randomUUID()}`,
        },
        owner,
      );
      expect(response.status).toBe(201);
      const { id } = await response.json<{ id: string }>();
      return id;
    };
    const first = await createRobot("first", projectId);
    const second = await createRobot("second", other);
    const renamed = await patch(
      `/api/robot-accounts/${first}`,
      { name: "renamed", role: "reporter" },
      owner,
    );
    expect(renamed.status).toBe(200);
    const { results } = await env.DB.prepare(
      `SELECT "id", "name", "project_role" AS "role" FROM "robot_account" WHERE "organization_id" = ? ORDER BY "name"`,
    )
      .bind(organizationId)
      .all();
    expect(results).toStrictEqual([
      { id: first, name: "renamed", role: "reporter" },
      { id: second, name: "second", role: "developer" },
    ]);

    const maintainer = await join("max", { role: "maintainer", projectId });
    const listed = await get("/api/robot-accounts", maintainer);
    const { items } = await listed.json<{ items: { id: string }[] }>();
    expect(items.map(({ id }) => id)).toStrictEqual([first]);
  });
});

describe("credential bindings", () => {
  it("unbinding one credential from one project leaves every other binding", async () => {
    const { createProject, organizationId, owner } = await createOrg("row-bindings");
    const projects = [await createProject("app"), await createProject("other")] as const;
    const createKey = async (keyId: string) => {
      const response = await post(
        "/api/apple/asc-api-keys",
        {
          ...credentialEnvelope(),
          name: keyId,
          keyId,
          issuerId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        },
        owner,
      );
      expect(response.status).toBe(201);
      const { id } = await response.json<{ id: string }>();
      return id;
    };
    const keys = [await createKey("ROWKEY0001"), await createKey("ROWKEY0002")] as const;
    const pathOf = (project: string, key: string) =>
      `/api/projects/${project}/credential-bindings/ascApiKey/${key}`;
    const bound = await Promise.all(
      projects.flatMap((project) =>
        keys.map(async (key) => statusOf(put(pathOf(project, key), {}, owner))),
      ),
    );
    expect(bound).toStrictEqual([201, 201, 201, 201]);
    const bindings = async () => {
      const { results } = await env.DB.prepare(
        `SELECT "project_id" AS "project", "resource_id" AS "key" FROM "project_credential_binding" WHERE "organization_id" = ?`,
      )
        .bind(organizationId)
        .all<{ project: string; key: string }>();
      return results.map(({ key, project }) => `${project} ${key}`).toSorted();
    };
    const all = projects.flatMap((project) => keys.map((key) => `${project} ${key}`));

    const unbound = await del(pathOf(projects[0], keys[0]), owner);
    expect(unbound.status).toBe(200);
    await expect(bindings()).resolves.toStrictEqual(all.slice(1).toSorted());

    // Deleting a credential takes its own bindings along, and only those.
    const deleted = await del(`/api/apple/asc-api-keys/${keys[0]}`, owner);
    expect(deleted.status).toBe(200);
    await expect(bindings()).resolves.toStrictEqual(
      projects.map((project) => `${project} ${keys[1]}`).toSorted(),
    );
  });
});

describe("a project of the same organization", () => {
  it("shows its builds and channels to nobody without a role on it", async () => {
    const { createProject, join } = await createOrg("row-outsider");
    const projectId = await createProject("app");
    const other = await createProject("other");
    const outsider = await join("dev", { role: "developer", projectId: other });
    const buildId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO "builds" ("id", "project_id", "platform", "distribution", "runtime_version", "metadata_json", "created_at") VALUES (?, ?, 'ios', 'app-store', '1.0.0', '{}', '2026-01-01T00:00:00.000Z')`,
    )
      .bind(buildId, projectId)
      .run();
    const channelId = await env.DB.prepare(`SELECT "id" FROM "channels" WHERE "project_id" = ?`)
      .bind(projectId)
      .first<string>("id");
    const paths = [
      `/api/builds?projectId=${projectId}`,
      `/api/builds/compatibility-matrix?projectId=${projectId}`,
      `/api/builds/${buildId}`,
      `/api/builds/${buildId}/install-link`,
      `/api/channels?projectId=${projectId}`,
      `/api/channels/${channelId}`,
      `/api/projects/${projectId}`,
      `/api/projects/${projectId}/members`,
      `/api/projects/${projectId}/credential-bindings`,
    ];
    const answers = await Promise.all(
      paths.map(async (path) => [path, await statusOf(get(path, outsider))]),
    );
    expect(answers).toStrictEqual(paths.map((path) => [path, 403]));
  });

  it("keeps its name when another one is renamed", async () => {
    const { createProject, organizationId, owner } = await createOrg("row-projects");
    const renamed = await createProject("renamed");
    await createProject("kept");
    const response = await patch(`/api/projects/${renamed}`, { name: "New name" }, owner);
    expect(response.status).toBe(200);
    const { results } = await env.DB.prepare(
      `SELECT "name" FROM "projects" WHERE "organization_id" = ? ORDER BY "slug"`,
    )
      .bind(organizationId)
      .all();
    expect(results).toStrictEqual([{ name: "kept" }, { name: "New name" }]);
  });

  it("deleting a branch deletes its updates and no others", async () => {
    const { createProject, owner } = await createOrg("row-branches");
    const projectId = await createProject("app");
    const createBranch = async (name: string) => {
      const response = await post("/api/branches", { projectId, name }, owner);
      expect(response.status).toBe(201);
      const { id } = await response.json<{ id: string }>();
      await seedUpdate({ id: `row-${name}`, branchId: id });
      return id;
    };
    const doomed = await createBranch("doomed");
    await createBranch("kept");
    const deleted = await del(`/api/branches/${doomed}`, owner);
    expect(deleted.status).toBe(200);
    const [updates, assets] = await env.DB.batch<{ id: string }>([
      env.DB.prepare(`SELECT "id" FROM "updates" WHERE "id" LIKE 'row-%'`),
      env.DB.prepare(
        `SELECT "update_id" AS "id" FROM "update_assets" WHERE "update_id" LIKE 'row-%'`,
      ),
    ]);
    expect([updates?.results, assets?.results]).toStrictEqual([
      [{ id: "row-kept" }],
      [{ id: "row-kept" }],
    ]);
  });

  it("pausing a channel pauses that one, and resuming opens it again", async () => {
    const { createProject, owner } = await createOrg("row-channels");
    const projectId = await createProject("app");
    const paused = async () => {
      const { results } = await env.DB.prepare(
        `SELECT "id", "is_paused" AS "paused" FROM "channels" WHERE "project_id" = ? ORDER BY "name"`,
      )
        .bind(projectId)
        .all<{ id: string; paused: number }>();
      return results;
    };
    const before = await paused();
    expect(before.length).toBeGreaterThan(1);
    const [first, ...others] = before;
    const pause = await post(`/api/channels/${first?.id}/pause`, {}, owner);
    expect(pause.status).toBe(200);
    await expect(paused()).resolves.toStrictEqual([{ ...first, paused: 1 }, ...others]);
    const resume = await post(`/api/channels/${first?.id}/resume`, {}, owner);
    expect(resume.status).toBe(200);
    await expect(paused()).resolves.toStrictEqual(before);
  });
});
