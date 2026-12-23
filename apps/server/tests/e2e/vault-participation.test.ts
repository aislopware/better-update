import { toBase64 } from "@better-update/encoding";
import { env } from "cloudflare:workers";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, parseCookies, patch, post } = setupE2EWorker();

// ── Vault participation (non-admin self-service) ─────────────────
// Regression coverage for the GITLAB-RBAC v2 cutover: `vaultAccess:*` became
// an org-admin rule, but the vault SELF-SERVICE surfaces (enrolling one's own
// device key, self-link, fetching one's wrap) must stay open to any principal
// with ≥ developer on some project — humans (`identity create`) and robots
// (CI `env pull`) alike. Blobs are opaque to the server (zero-knowledge), so
// random base64 stands in for real crypto, as in vault-flow.test.ts.

const rand = () => crypto.randomUUID();
const opaque = () => toBase64(crypto.getRandomValues(new Uint8Array(48)));

const recipientBody = (kind: "device" | "recovery", label: string) => ({
  kind,
  publicKey: `age1${rand()}${rand()}`,
  label,
  fingerprint: `SHA256:${rand()}`,
});

const wrapFor = (userEncryptionKeyId: string) => ({ userEncryptionKeyId, wrappedKey: opaque() });

describe("Vault participation cross-flow", () => {
  let cookiesA: string;
  let cookiesB: string;
  let organizationId: string;
  let projectId: string;
  let memberBId: string;
  let deviceA: string;
  let deviceB: string;
  let deviceB2: string;
  let recovery: string;
  let machineKeyId: string;
  let robotBearer: string;

  const credentialRecipients = async () => {
    const res = await get("/api/vault/wraps", { cookie: cookiesA });
    const { recipients } = await res.json<{ recipients: { userEncryptionKeyId: string }[] }>();
    return recipients.map((recipient) => recipient.userEncryptionKeyId);
  };

  const pendingRotations = async () => {
    const res = await get("/api/vault", { cookie: cookiesA });
    const vault = await res.json();
    return { credentials: vault.rotationPending, env: vault.envRotationPending };
  };

  /** Stands in for the rotation an admin runs, so the next flag is a new one. */
  const clearRotationPending = async () =>
    env.DB.prepare(
      `UPDATE "org_vaults" SET "rotation_pending" = 0, "env_rotation_pending" = 0 WHERE "organization_id" = ?`,
    )
      .bind(organizationId)
      .run();

  const droppedMachineKeys = async (reason: string) => {
    const row = await env.DB.prepare(
      `SELECT "metadata" FROM "audit_logs" WHERE "action" = 'vault.recipient.dropped' AND json_extract("metadata", '$.reason') = ?`,
    )
      .bind(reason)
      .first<{ metadata: string }>();
    return row === null ? null : JSON.parse(row.metadata).droppedMachineKeyIds;
  };

  // ── Section 1: owner org + project, member B joins ──────────────

  it("owner signs up, creates an org and a project", async () => {
    const signup = await post("/api/auth/sign-up/email", {
      name: "Vault Owner",
      email: "vp-owner@example.com",
      password: "SecureP@ss123",
    });
    expect(signup.status).toBe(200);
    cookiesA = parseCookies(signup);

    const orgRes = await post(
      "/api/auth/organization/create",
      { name: "VP Org", slug: "vp-org" },
      { cookie: cookiesA },
    );
    expect(orgRes.status).toBe(200);
    ({ id: organizationId } = await orgRes.json());
    cookiesA = parseCookies(orgRes) || cookiesA;

    const active = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookiesA },
    );
    expect(active.status).toBe(200);
    cookiesA = parseCookies(active) || cookiesA;

    const projectRes = await post(
      "/api/projects",
      { name: "VP Project", slug: "vp-project" },
      { cookie: cookiesA },
    );
    expect(projectRes.status).toBe(201);
    ({ id: projectId } = await projectRes.json());
  });

  it("member B is invited and joins as a plain org member", async () => {
    const invite = await post(
      "/api/invitations",
      { email: "vp-bob@example.com", role: "member" },
      { cookie: cookiesA },
    );
    expect(invite.status).toBe(201);
    const { id: invitationId } = await invite.json();

    const signup = await post("/api/auth/sign-up/email", {
      name: "Member Bob",
      email: "vp-bob@example.com",
      password: "SecureP@ss123",
    });
    expect(signup.status).toBe(200);
    // The email/password test path leaves email_verified=0, which better-auth's
    // org plugin blocks from accepting invitations — verify in D1 + re-sign-in
    // (same workaround as org-members-flow.test.ts).
    await env.DB.prepare(`UPDATE "user" SET "email_verified" = 1 WHERE "email" = ?`)
      .bind("vp-bob@example.com")
      .run();
    const signin = await post("/api/auth/sign-in/email", {
      email: "vp-bob@example.com",
      password: "SecureP@ss123",
    });
    expect(signin.status).toBe(200);
    cookiesB = parseCookies(signin);

    const accept = await post(
      "/api/auth/organization/accept-invitation",
      { invitationId },
      { cookie: cookiesB },
    );
    expect(accept.status).toBe(200);

    const active = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookiesB },
    );
    expect(active.status).toBe(200);
    cookiesB = parseCookies(active) || cookiesB;

    const members = await get(
      `/api/auth/organization/list-members?organizationId=${organizationId}`,
      { cookie: cookiesA },
    );
    const membersBody = await members.json();
    const memberList = Array.isArray(membersBody) ? membersBody : (membersBody.members ?? []);
    memberBId = memberList.find(
      (member: { user: { email: string } }) => member.user.email === "vp-bob@example.com",
    ).id;
  });

  // ── Section 2: participation gate on device-key enrolment ───────

  it("a member with NO project role cannot enroll a device key (escalation guard)", async () => {
    const res = await post("/api/encryption-keys", recipientBody("device", "Bob laptop"), {
      cookie: cookiesB,
    });
    expect(res.status).toBe(403);
  });

  it("a developer on some project CAN enroll a device key (`identity create`)", async () => {
    const grant = await post(
      `/api/projects/${projectId}/members`,
      { principalType: "member", principalId: memberBId, role: "developer" },
      { cookie: cookiesA },
    );
    expect(grant.status).toBe(201);

    const res = await post("/api/encryption-keys", recipientBody("device", "Bob laptop"), {
      cookie: cookiesB,
    });
    expect(res.status).toBe(201);
    ({ id: deviceB } = await res.json());
  });

  // ── Section 3: bootstrap + admin grant + member unlock ──────────

  it("owner bootstraps the vault and grants Bob's device", async () => {
    const deviceAResponse = await post(
      "/api/encryption-keys",
      recipientBody("device", "Owner laptop"),
      { cookie: cookiesA },
    );
    ({ id: deviceA } = await deviceAResponse.json());
    const recoveryResponse = await post(
      "/api/encryption-keys",
      recipientBody("recovery", "Offline recovery"),
      { cookie: cookiesA },
    );
    ({ id: recovery } = await recoveryResponse.json());

    const bootstrap = await post(
      "/api/vault",
      {
        wraps: [wrapFor(deviceA), wrapFor(recovery)],
        envWraps: [
          { recipientKind: "recovery", recipientId: recovery, wrappedKey: opaque() },
          { recipientKind: "device", recipientId: deviceA, wrappedKey: opaque() },
        ],
      },
      { cookie: cookiesA },
    );
    expect(bootstrap.status).toBe(201);

    const grant = await post(
      "/api/vault/wraps",
      { vaultVersion: 1, wrap: wrapFor(deviceB) },
      { cookie: cookiesA },
    );
    expect(grant.status).toBe(201);
  });

  it("the developer member fetches their own wrap (vault unlock)", async () => {
    const res = await get(`/api/vault/wraps/${deviceB}`, { cookie: cookiesB });
    expect(res.status).toBe(200);
    const resBody = await res.json();
    expect(resBody.wrappedKey).toBeTypeOf("string");
  });

  it("the developer member self-links a second device (no admin needed)", async () => {
    const registered = await post("/api/encryption-keys", recipientBody("device", "Bob desktop"), {
      cookie: cookiesB,
    });
    expect(registered.status).toBe(201);
    ({ id: deviceB2 } = await registered.json());

    const res = await post(
      "/api/vault/wraps",
      { vaultVersion: 1, wrap: wrapFor(deviceB2) },
      { cookie: cookiesB },
    );
    expect(res.status).toBe(201);
  });

  // ── Section 4: robot (CI) participation via its project role ────

  it("a project robot fetches its wraps with its bearer (CI env pull path)", async () => {
    const robotRes = await post(
      "/api/robot-accounts",
      {
        name: "vp-ci",
        projectId,
        role: "developer",
        publicKey: `age1${rand()}${rand()}`,
        fingerprint: `SHA256:${rand()}`,
      },
      { cookie: cookiesA },
    );
    expect(robotRes.status).toBe(201);
    const robot = await robotRes.json();
    machineKeyId = robot.userEncryptionKeyId;
    robotBearer = robot.bearerSecret;

    const cvGrant = await post(
      "/api/vault/wraps",
      { vaultVersion: 1, wrap: wrapFor(machineKeyId) },
      { cookie: cookiesA },
    );
    expect(cvGrant.status).toBe(201);
    const envGrant = await post(
      "/api/env-vault/wraps",
      {
        envVaultVersion: 1,
        wrap: { recipientKind: "machine", recipientId: machineKeyId, wrappedKey: opaque() },
      },
      { cookie: cookiesA },
    );
    expect(envGrant.status).toBe(201);

    const bearer = { authorization: `Bearer ${robotBearer}` };
    const cvWrap = await get(`/api/vault/wraps/${machineKeyId}`, bearer);
    expect(cvWrap.status).toBe(200);
    const envWrap = await get(`/api/env-vault/wraps/machine/${machineKeyId}`, bearer);
    expect(envWrap.status).toBe(200);
  });

  // ── Section 5: downgrade to reporter strips participation ───────

  it("downgrading the member to reporter reconciles their wraps away", async () => {
    const downgrade = await patch(
      `/api/projects/${projectId}/members/${memberBId}`,
      { principalType: "member", role: "reporter" },
      { cookie: cookiesA },
    );
    expect(downgrade.status).toBe(200);

    // The gate closes first (403 before any wrap lookup) …
    const wrap = await get(`/api/vault/wraps/${deviceB}`, { cookie: cookiesB });
    expect(wrap.status).toBe(403);
    const enroll = await post("/api/encryption-keys", recipientBody("device", "Bob phone"), {
      cookie: cookiesB,
    });
    expect(enroll.status).toBe(403);

    // … and the reconcile dropped both of Bob's wraps + flagged rotation.
    const wraps = await get("/api/vault/wraps", { cookie: cookiesA });
    const { recipients } = await wraps.json<{
      recipients: { userEncryptionKeyId: string }[];
    }>();
    const recipientIds = recipients.map((recipient) => recipient.userEncryptionKeyId);
    expect(recipientIds).not.toContain(deviceB);
    expect(recipientIds).not.toContain(deviceB2);
    const vault = await get("/api/vault", { cookie: cookiesA });
    const vaultBody = await vault.json();
    expect(vaultBody.rotationPending).toBe(true);
  });

  it("removing the reporter row entirely keeps the gate closed", async () => {
    const remove = await del(
      `/api/projects/${projectId}/members/${memberBId}?principalType=member`,
      { cookie: cookiesA },
    );
    expect(remove.status).toBe(200);

    const res = await post("/api/encryption-keys", recipientBody("device", "Bob tablet"), {
      cookie: cookiesB,
    });
    expect(res.status).toBe(403);
  });

  it("re-adding a developer as reporter drops their wraps too", async () => {
    const addAs = async (role: "developer" | "reporter") =>
      post(
        `/api/projects/${projectId}/members`,
        { principalType: "member", principalId: memberBId, role },
        { cookie: cookiesA },
      );
    const grant = await addAs("developer");
    expect(grant.status).toBe(201);
    const enrolled = await post("/api/encryption-keys", recipientBody("device", "Bob again"), {
      cookie: cookiesB,
    });
    const { id: deviceB3 } = await enrolled.json();
    const wrapped = await post(
      "/api/vault/wraps",
      { vaultVersion: 1, wrap: wrapFor(deviceB3) },
      { cookie: cookiesA },
    );
    expect(wrapped.status).toBe(201);
    await clearRotationPending();

    const downgrade = await addAs("reporter");
    expect(downgrade.status).toBe(201);

    await expect(credentialRecipients()).resolves.not.toContain(deviceB3);
    await expect(pendingRotations()).resolves.toStrictEqual({ credentials: true, env: false });
  });

  it("a member who leaves takes no vault access along", async () => {
    const grant = await patch(
      `/api/projects/${projectId}/members/${memberBId}`,
      { principalType: "member", role: "developer" },
      { cookie: cookiesA },
    );
    expect(grant.status).toBe(200);
    const enrolled = await post("/api/encryption-keys", recipientBody("device", "Bob last"), {
      cookie: cookiesB,
    });
    const { id: deviceB4 } = await enrolled.json();
    const wrapped = await post(
      "/api/vault/wraps",
      { vaultVersion: 1, wrap: wrapFor(deviceB4) },
      { cookie: cookiesA },
    );
    expect(wrapped.status).toBe(201);
    await clearRotationPending();

    const left = await del(`/api/members/${memberBId}`, { cookie: cookiesB });
    expect(left.status).toBe(200);

    await expect(credentialRecipients()).resolves.not.toContain(deviceB4);
    await expect(pendingRotations()).resolves.toStrictEqual({ credentials: true, env: false });
  });

  // ── Section 6: a deleted robot loses its vault access ───────────

  it("revoking a robot drops its wraps, flags both vaults and audits it", async () => {
    await clearRotationPending();
    const { items } = await get("/api/robot-accounts", { cookie: cookiesA }).then(async (res) =>
      res.json<{ items: { id: string; userEncryptionKeyId: string }[] }>(),
    );
    const robotId = items.find((robot) => robot.userEncryptionKeyId === machineKeyId)?.id;

    const revoked = await del(`/api/robot-accounts/${robotId}`, { cookie: cookiesA });
    expect(revoked.status).toBe(200);

    await expect(credentialRecipients()).resolves.not.toContain(machineKeyId);
    await expect(pendingRotations()).resolves.toStrictEqual({ credentials: true, env: true });
    await expect(droppedMachineKeys(`robot-revoke:${robotId}`)).resolves.toStrictEqual([
      machineKeyId,
    ]);
  });

  it("deleting a project does the same for its robots", async () => {
    const robotRes = await post(
      "/api/robot-accounts",
      {
        name: "vp-ci-2",
        projectId,
        role: "developer",
        publicKey: `age1${rand()}${rand()}`,
        fingerprint: `SHA256:${rand()}`,
      },
      { cookie: cookiesA },
    );
    const { userEncryptionKeyId } = await robotRes.json();
    const wrapped = await post(
      "/api/vault/wraps",
      { vaultVersion: 1, wrap: wrapFor(userEncryptionKeyId) },
      { cookie: cookiesA },
    );
    expect(wrapped.status).toBe(201);
    await clearRotationPending();

    const deleted = await del(`/api/projects/${projectId}`, { cookie: cookiesA });
    expect(deleted.status).toBe(200);

    await expect(credentialRecipients()).resolves.not.toContain(userEncryptionKeyId);
    // This robot was never granted the env vault, so only the other one waits.
    await expect(pendingRotations()).resolves.toStrictEqual({ credentials: true, env: false });
    await expect(droppedMachineKeys(`project-delete:${projectId}`)).resolves.toStrictEqual([
      userEncryptionKeyId,
    ]);
  });
});
