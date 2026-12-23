import { toBase64 } from "@better-update/encoding";
import { env } from "cloudflare:workers";

import { createOrg } from "../helpers/e2e-org";
import { jsonOf, setupE2EWorker, statusOf } from "../helpers/e2e-worker-pool";

const { del, get, patch, post, postNoBody, put } = setupE2EWorker();

const rand = () => crypto.randomUUID();
const opaque = () => toBase64(crypto.getRandomValues(new Uint8Array(48)));
const recipientBody = (kind: "device" | "recovery") => ({
  kind,
  publicKey: `age1${rand()}${rand()}`,
  label: kind,
  fingerprint: `SHA256:${rand()}`,
});

type Actor = Awaited<ReturnType<typeof createOrg>>["owner"];
let created = 0;

/** The bearer the CLI gets for a signed-in browser. */
const cliSession = async (actor: Actor) => {
  const generated = await get("/api/auth/one-time-token/generate", actor);
  const { token } = await generated.json();
  const verified = await post("/api/auth/one-time-token/verify", { token });
  expect(verified.status).toBe(200);
  return { authorization: `Bearer ${verified.headers.get("set-auth-token")}` };
};

/** An org with two projects, an admin, and a member without any grant. */
const setup = async () => {
  created += 1;
  const slug = `orgwide-${created}`;
  const org = await createOrg(slug);
  const [first, second] = [await org.createProject("first"), await org.createProject("second")];
  const admin = await org.join("admin");
  await env.DB.prepare(`UPDATE "member" SET "role" = 'admin' WHERE "id" = ?`)
    .bind(`${slug}-member-admin`)
    .run();
  const member = await org.join("member");
  const ownerMemberId = await env.DB.prepare(
    `SELECT "id" FROM "member" WHERE "organization_id" = ? AND "role" = 'owner'`,
  )
    .bind(org.organizationId)
    .first<string>("id");
  return {
    ...org,
    slug,
    first,
    second,
    admin,
    member,
    memberId: `${slug}-member-member`,
    ownerMemberId,
  };
};

const canRead = async (projectId: string, actor: Actor) => {
  const response = await get(`/api/branches?projectId=${projectId}`, actor);
  return response.status;
};

describe("org-wide project membership", () => {
  it("gives a member every project of the org, and takes it away again", async () => {
    const { admin, first, member, memberId, second } = await setup();
    const readable = async () => Promise.all([canRead(first, member), canRead(second, member)]);
    await expect(readable()).resolves.toStrictEqual([403, 403]);

    const granted = await put(`/api/members/${memberId}/all-projects`, { role: "reporter" }, admin);
    expect(granted.status).toBe(200);
    await expect(granted.json()).resolves.toStrictEqual({
      principalId: memberId,
      role: "reporter",
    });
    await expect(readable()).resolves.toStrictEqual([200, 200]);

    const { items } = await jsonOf(get("/api/members/project-memberships", admin));
    expect(items).toContainEqual({
      principalId: memberId,
      allProjectsRole: "reporter",
      projects: [],
    });

    await expect(statusOf(del(`/api/members/${memberId}/all-projects`, admin))).resolves.toBe(200);
    await expect(readable()).resolves.toStrictEqual([403, 403]);
    await expect(statusOf(del(`/api/members/${memberId}/all-projects`, admin))).resolves.toBe(404);

    const audited = await env.DB.prepare(
      `SELECT "action" FROM "audit_logs" WHERE "resource_id" = ? ORDER BY "created_at"`,
    )
      .bind(memberId)
      .all<{ action: string }>();
    expect(audited.results.map((row) => row.action)).toStrictEqual([
      "projectMember.all_projects_set",
      "projectMember.all_projects_remove",
    ]);
  });

  it("refuses a member granting or removing it, a maintainer included", async () => {
    const { first, join, member, memberId, owner } = await setup();
    const maintainer = await join("maintainer", { role: "maintainer", projectId: first });
    const target = `/api/members/${memberId}/all-projects`;

    const refused = [member, maintainer];
    const granted = await Promise.all(
      refused.map(async (actor) => statusOf(put(target, { role: "maintainer" }, actor))),
    );
    expect(granted).toStrictEqual([403, 403]);
    await expect(statusOf(put(target, { role: "reporter" }, owner))).resolves.toBe(200);
    const removed = await Promise.all(refused.map(async (actor) => statusOf(del(target, actor))));
    expect(removed).toStrictEqual([403, 403]);
    await expect(canRead(first, member)).resolves.toBe(200);
  });

  it("does not reach a member of another org, or the owner", async () => {
    const ours = await setup();
    const theirs = await setup();
    const foreign = `/api/members/${theirs.memberId}/all-projects`;

    await expect(statusOf(put(foreign, { role: "maintainer" }, ours.owner))).resolves.toBe(404);
    await expect(statusOf(put(foreign, { role: "reporter" }, theirs.owner))).resolves.toBe(200);
    await expect(statusOf(del(foreign, ours.owner))).resolves.toBe(404);
    await expect(canRead(theirs.first, theirs.member)).resolves.toBe(200);
    await expect(
      statusOf(
        put(`/api/members/${ours.ownerMemberId}/all-projects`, { role: "reporter" }, ours.owner),
      ),
    ).resolves.toBe(409);
  });

  it.each([
    [
      "lowering it to reporter",
      async (id: string, owner: Actor) =>
        put(`/api/members/${id}/all-projects`, { role: "reporter" }, owner),
    ],
    [
      "removing it",
      async (id: string, owner: Actor) => del(`/api/members/${id}/all-projects`, owner),
    ],
  ] as const)("%s ends the member's vault access", async (_name, change) => {
    const { member, memberId, owner } = await setup();
    const grant = await put(`/api/members/${memberId}/all-projects`, { role: "developer" }, owner);
    expect(grant.status).toBe(200);

    const enroll = async (kind: "device" | "recovery", actor: Actor) => {
      const response = await post("/api/encryption-keys", recipientBody(kind), actor);
      expect(response.status).toBe(201);
      const { id } = await response.json<{ id: string }>();
      return id;
    };
    const recovery = await enroll("recovery", owner);
    const device = await enroll("device", member);
    const boot = await post(
      "/api/vault",
      {
        wraps: [recovery, device].map((userEncryptionKeyId) => ({
          userEncryptionKeyId,
          wrappedKey: opaque(),
        })),
        envWraps: [
          { recipientKind: "recovery", recipientId: recovery, wrappedKey: opaque() },
          { recipientKind: "device", recipientId: device, wrappedKey: opaque() },
        ],
      },
      owner,
    );
    expect(boot.status).toBe(201);
    await expect(statusOf(get(`/api/vault/wraps/${device}`, member))).resolves.toBe(200);

    await expect(statusOf(change(memberId, owner))).resolves.toBe(200);

    const { recipients } = await jsonOf(get("/api/vault/wraps", owner));
    expect(
      recipients.map((recipient: { userEncryptionKeyId: string }) => recipient.userEncryptionKeyId),
    ).toStrictEqual([recovery]);
    const envWraps = await jsonOf(get("/api/env-vault/wraps", owner));
    expect(
      envWraps.recipients.map((recipient: { recipientId: string }) => recipient.recipientId),
    ).toStrictEqual([recovery]);
    const vault = await jsonOf(get("/api/vault", owner));
    expect(vault).toMatchObject({ rotationPending: true, envRotationPending: true });
  });
});

describe("robot management", () => {
  const mint = async (projectId: string, owner: Actor) => {
    const response = await post(
      "/api/robot-accounts",
      {
        name: "ci",
        publicKey: `age1${rand()}${rand()}`,
        fingerprint: `SHA256:${rand()}`,
        projectId,
        role: "reporter",
      },
      owner,
    );
    expect(response.status).toBe(201);
    return response.json<{ id: string; bearerSecret: string }>();
  };

  const listedTo = async (actor: Actor) => {
    const { items } = await jsonOf(get("/api/robot-accounts", actor));
    return items.map(({ id, name, role }: Record<string, unknown>) => ({ id, name, role }));
  };

  it("takes Maintainer on the robot's own project to change, rotate or list it", async () => {
    const { admin, first, join, owner, second } = await setup();
    const robot = await mint(first, owner);
    const path = `/api/robot-accounts/${robot.id}`;
    const developer = await join("developer", { role: "developer", projectId: first });
    const elsewhere = await join("elsewhere", { role: "maintainer", projectId: second });
    const maintainer = await join("maintainer", { role: "maintainer", projectId: first });

    const attempts = async (actor: Actor) => [
      await statusOf(patch(path, { role: "maintainer" }, actor)),
      await statusOf(postNoBody(`${path}/rotate`, actor)),
      await listedTo(actor),
    ];
    await expect(attempts(developer)).resolves.toStrictEqual([403, 403, []]);
    await expect(attempts(elsewhere)).resolves.toStrictEqual([403, 403, []]);
    // Refused means unchanged: the first bearer still works, with its first role.
    const asRobot = { authorization: `Bearer ${robot.bearerSecret}` };
    await expect(statusOf(get(`/api/branches?projectId=${first}`, asRobot))).resolves.toBe(200);
    await expect(statusOf(patch(path, {}, maintainer))).resolves.toBe(200);
    const unchanged = [{ id: robot.id, name: "ci", role: "reporter" }];
    await expect(listedTo(maintainer)).resolves.toStrictEqual(unchanged);
    await expect(listedTo(admin)).resolves.toStrictEqual(unchanged);

    const renamed = await patch(path, { name: "ci-2" }, maintainer);
    await expect(renamed.json()).resolves.toMatchObject({ name: "ci-2", role: "reporter" });
    const promoted = await patch(path, { role: "developer" }, maintainer);
    await expect(promoted.json()).resolves.toMatchObject({ name: "ci-2", role: "developer" });

    const rotated = await postNoBody(`${path}/rotate`, maintainer);
    expect(rotated.status).toBe(200);
    const { bearerSecret } = await rotated.json();
    await expect(statusOf(get(`/api/branches?projectId=${first}`, asRobot))).resolves.toBe(401);
    await expect(
      statusOf(
        get(`/api/branches?projectId=${first}`, { authorization: `Bearer ${bearerSecret}` }),
      ),
    ).resolves.toBe(200);
  });

  it("answers 404 for a robot of another org", async () => {
    const ours = await setup();
    const theirs = await setup();
    const robot = await mint(theirs.first, theirs.owner);
    const path = `/api/robot-accounts/${robot.id}`;
    await expect(statusOf(patch(path, { role: "maintainer" }, ours.owner))).resolves.toBe(404);
    await expect(statusOf(postNoBody(`${path}/rotate`, ours.owner))).resolves.toBe(404);
  });
});

describe("account keys", () => {
  const body = () => ({
    agePublicKey: `age1${rand()}${rand()}`,
    ed25519PublicKey: toBase64(crypto.getRandomValues(new Uint8Array(32))),
    fingerprint: `SHA256:${rand()}`,
    kdfParams: { time: 3, memory: 65_536, parallelism: 1 },
    salt: opaque(),
    escrowCt: opaque(),
  });

  it("keeps one live key per user, listed only to the user's own orgs", async () => {
    const ours = await setup();
    const theirs = await setup();
    const developer = await ours.join("dev", { role: "developer", projectId: ours.first });

    await expect(statusOf(post("/api/account-keys", body(), ours.member))).resolves.toBe(403);
    const registered = await post("/api/account-keys", body(), developer);
    expect(registered.status).toBe(201);
    const key = await registered.json();
    expect(key).not.toHaveProperty("escrowCt");
    await expect(statusOf(post("/api/account-keys", body(), developer))).resolves.toBe(409);
    const foreign = await post("/api/account-keys", body(), theirs.owner);
    expect(foreign.status).toBe(201);

    await expect(statusOf(get("/api/account-keys", ours.member))).resolves.toBe(403);
    const { items } = await jsonOf(get("/api/account-keys", ours.owner));
    expect(items.map(({ id }: { id: string }) => id)).toStrictEqual([key.id]);
  });

  it("reseals and returns only the caller's own escrow, to a CLI session", async () => {
    const ours = await setup();
    const developer = await ours.join("dev", { role: "developer", projectId: ours.first });
    const mine = body();
    const other = body();
    await expect(statusOf(post("/api/account-keys", mine, developer))).resolves.toBe(201);
    await expect(statusOf(post("/api/account-keys", other, ours.owner))).resolves.toBe(201);

    // A browser without a passkey step-up gets neither.
    await expect(statusOf(get("/api/account-keys/me", developer))).resolves.toBe(403);
    await expect(statusOf(patch("/api/account-keys/me", body(), developer))).resolves.toBe(403);

    const cli = await cliSession(developer);
    await expect(jsonOf(get("/api/account-keys/me", cli))).resolves.toMatchObject({
      fingerprint: mine.fingerprint,
      escrowCt: mine.escrowCt,
    });
    const next = {
      kdfParams: { time: 4, memory: 65_536, parallelism: 1 },
      salt: opaque(),
      escrowCt: opaque(),
    };
    await expect(statusOf(patch("/api/account-keys/me", next, cli))).resolves.toBe(200);
    await expect(jsonOf(get("/api/account-keys/me", cli))).resolves.toMatchObject({
      fingerprint: mine.fingerprint,
      ...next,
    });
    const owner = await cliSession(ours.owner);
    await expect(jsonOf(get("/api/account-keys/me", owner))).resolves.toMatchObject({
      escrowCt: other.escrowCt,
      salt: other.salt,
    });
    // A member without a role on any project has no use for a key.
    await expect(
      statusOf(get("/api/account-keys/me", await cliSession(ours.member))),
    ).resolves.toBe(403);
  });
});
