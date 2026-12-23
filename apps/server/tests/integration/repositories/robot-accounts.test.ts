import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";

import { CryptoServiceLive } from "../../../src/cloudflare/crypto-service";
import { RobotAccountRepo, RobotAccountRepoLive } from "../../../src/repositories/robot-accounts";
import { auditEntryFor } from "../../helpers/audit-entry";
import { runWithLayerAndEnv } from "../../helpers/runtime";

import type { RobotAccountRepository } from "../../../src/repositories/robot-accounts";

// ── Setup ─────────────────────────────────────────────────────────

// `RobotAccountRepoLive` yields `CryptoService`; provide its Live adapter so the
// repo hashes through the same Web Crypto path the worker uses. The composed
// layer has no outstanding requirements, so `runWithLayerAndEnv` runs it against
// the real local D1 (env.DB).
const REPO = RobotAccountRepoLive.pipe(Layer.provide(CryptoServiceLive));

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, RobotAccountRepo>) =>
  runWithLayerAndEnv(effect, REPO, env);

const insertOrg = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, `Org ${id}`, `${id}-slug`, "2026-01-01T00:00:00Z")
    .run();

// Robots are project-scoped (GITLAB-RBAC-SPEC §1b, v2): every robot row
// carries its project + role, so each org gets a fixture project.
const insertProject = async (id: string, organizationId: string) =>
  env.DB.prepare(
    `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at")
     VALUES (?, ?, ?, ?, '2026-01-01T00:00:00Z')`,
  )
    .bind(id, organizationId, `Project ${id}`, `${id}-slug`)
    .run();

// `create` mints the machine-kind vault recipient itself (one atomic batch with
// the robot row), so each call just needs a unique keypair fixture.
const createRobot = async (organizationId: string, name: string) =>
  run(
    Effect.gen(function* () {
      const repo = yield* RobotAccountRepo;
      return yield* repo.create({
        organizationId,
        name,
        projectId: `proj-${organizationId}`,
        role: "developer",
        publicKey: `age1fixture-${organizationId}-${name}`,
        fingerprint: `SHA256:fixture-${organizationId}-${name}`,
      });
    }),
  );

beforeAll(async () => {
  await insertOrg("org-robot-1");
  await insertOrg("org-robot-2");
  await insertProject("proj-org-robot-1", "org-robot-1");
  await insertProject("proj-org-robot-2", "org-robot-2");
});

// ── Tests ─────────────────────────────────────────────────────────

const revoke = (repo: RobotAccountRepository, id: string, organizationId: string) =>
  repo.revoke({
    id,
    organizationId,
    audit: auditEntryFor(organizationId, {
      action: "robotAccount.delete",
      resourceType: "robotAccount",
      resourceId: id,
    }),
  });

describe("RobotAccountRepo — create → verifyBearer (the linchpin)", () => {
  it("a self-minted bearer verifies and resolves to the minting org (with its name)", async () => {
    const created = await createRobot("org-robot-1", "ci-deploy");

    expect(created.bearerSecret.startsWith("bu_robot_")).toBe(true);
    expect(created.model.userEncryptionKeyId).not.toBeNull();

    const verified = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.verifyBearer({ plaintext: created.bearerSecret });
      }),
    );
    expect(verified).toStrictEqual({
      id: created.model.id,
      organizationId: "org-robot-1",
      name: "ci-deploy",
      projectId: "proj-org-robot-1",
      role: "developer",
    });
  });

  it("stores a bearer start that tells robots apart, and rotation renews it", async () => {
    const [first, second] = [
      await createRobot("org-robot-1", "start-a"),
      await createRobot("org-robot-1", "start-b"),
    ];
    const rotated = await run(
      RobotAccountRepo.use((repo) =>
        repo.rotateBearer({ id: second.model.id, organizationId: "org-robot-1" }),
      ),
    );
    const afterRotation = await run(
      RobotAccountRepo.use((repo) =>
        repo.findById({ id: second.model.id, organizationId: "org-robot-1" }),
      ),
    );

    for (const [start, secret] of [
      [first.model.bearerStart, first.bearerSecret],
      [second.model.bearerStart, second.bearerSecret],
      [afterRotation.bearerStart, rotated.bearerSecret],
    ] as const) {
      expect(start.length).toBeGreaterThan("bu_robot_".length);
      expect(secret.startsWith(start)).toBe(true);
    }
    expect(
      new Set([first.model.bearerStart, second.model.bearerStart, afterRotation.bearerStart]).size,
    ).toBe(3);
  });

  it("create also lands the machine-kind vault recipient row, linked 1:1", async () => {
    const created = await createRobot("org-robot-1", "with-key");

    const keyRow = await env.DB.prepare(
      `SELECT "kind", "organization_id", "user_id", "label", "public_key"
       FROM "user_encryption_keys" WHERE "id" = ?`,
    )
      .bind(created.model.userEncryptionKeyId)
      .first<{
        kind: string;
        organization_id: string;
        user_id: string | null;
        label: string;
        public_key: string;
      }>();

    expect(keyRow).not.toBeNull();
    expect(keyRow?.kind).toBe("machine");
    expect(keyRow?.organization_id).toBe("org-robot-1");
    expect(keyRow?.user_id).toBeNull();
    expect(keyRow?.label).toBe("with-key");
    expect(keyRow?.public_key).toBe("age1fixture-org-robot-1-with-key");
  });

  it("a tampered plaintext does NOT verify (hash binds the exact bearer)", async () => {
    const created = await createRobot("org-robot-1", "tamper");

    const last = created.bearerSecret.at(-1);
    const tampered = `${created.bearerSecret.slice(0, -1)}${last === "a" ? "b" : "a"}`;
    const verified = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.verifyBearer({ plaintext: tampered });
      }),
    );
    expect(verified).toBeNull();
  });
});

describe("RobotAccountRepo — revoked_at tombstones are dead to every query", () => {
  // The 0077 backfill copied revoked machine keys into robot_account with their
  // revoked_at set (cleaned up by 0080). Even if such a row exists, it must be
  // unreachable: not listed, not findable, not rotatable, and never verifying.
  it("a revoked row cannot verify, list, resolve, or be re-armed via rotate", async () => {
    const created = await createRobot("org-robot-1", "tombstone");
    await env.DB.prepare(`UPDATE "robot_account" SET "revoked_at" = ? WHERE "id" = ?`)
      .bind("2026-01-02T00:00:00Z", created.model.id)
      .run();

    const verified = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.verifyBearer({ plaintext: created.bearerSecret });
      }),
    );
    expect(verified).toBeNull();

    const listed = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.list({ organizationId: "org-robot-1" });
      }),
    );
    expect(listed.some((model) => model.id === created.model.id)).toBe(false);

    const found = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo
          .findById({ id: created.model.id, organizationId: "org-robot-1" })
          .pipe(Effect.result);
      }),
    );
    expect(found._tag).toBe("Failure");

    const rotated = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo
          .rotateBearer({ id: created.model.id, organizationId: "org-robot-1" })
          .pipe(Effect.result);
      }),
    );
    expect(rotated._tag).toBe("Failure");

    const updated = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo
          .update({ id: created.model.id, organizationId: "org-robot-1", name: "renamed" })
          .pipe(Effect.result);
      }),
    );
    expect(updated._tag).toBe("Failure");
  });
});

describe("RobotAccountRepo — update (rename / role change in place)", () => {
  it("renames the robot AND relabels its linked machine recipient atomically", async () => {
    const created = await createRobot("org-robot-1", "old-name");

    const updated = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.update({
          id: created.model.id,
          organizationId: "org-robot-1",
          name: "new-name",
        });
      }),
    );
    expect(updated.name).toBe("new-name");
    // Everything else is untouched.
    expect(updated.role).toBe("developer");
    expect(updated.projectId).toBe("proj-org-robot-1");
    expect(updated.userEncryptionKeyId).toBe(created.model.userEncryptionKeyId);

    const keyRow = await env.DB.prepare(`SELECT "label" FROM "user_encryption_keys" WHERE "id" = ?`)
      .bind(created.model.userEncryptionKeyId)
      .first<{ label: string }>();
    expect(keyRow?.label).toBe("new-name");
  });

  it("changes the role alone, leaving name + vault label untouched", async () => {
    const created = await createRobot("org-robot-1", "role-change");

    const updated = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.update({
          id: created.model.id,
          organizationId: "org-robot-1",
          role: "maintainer",
        });
      }),
    );
    expect(updated.role).toBe("maintainer");
    expect(updated.name).toBe("role-change");

    // The new role is live for auth immediately (verifyBearer reads the row).
    const verified = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.verifyBearer({ plaintext: created.bearerSecret });
      }),
    );
    expect(verified?.role).toBe("maintainer");

    const keyRow = await env.DB.prepare(`SELECT "label" FROM "user_encryption_keys" WHERE "id" = ?`)
      .bind(created.model.userEncryptionKeyId)
      .first<{ label: string }>();
    expect(keyRow?.label).toBe("role-change");
  });

  it("an empty patch is a no-op returning the current row", async () => {
    const created = await createRobot("org-robot-1", "noop");

    const updated = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.update({ id: created.model.id, organizationId: "org-robot-1" });
      }),
    );
    expect(updated).toStrictEqual(created.model);
  });

  it("is org-scoped: another org's id is NotFound and nothing changes", async () => {
    const created = await createRobot("org-robot-2", "cross-org");

    const crossOrg = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo
          .update({ id: created.model.id, organizationId: "org-robot-1", name: "stolen" })
          .pipe(Effect.result);
      }),
    );
    expect(crossOrg._tag).toBe("Failure");

    const found = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.findById({ id: created.model.id, organizationId: "org-robot-2" });
      }),
    );
    expect(found.name).toBe("cross-org");
  });
});

describe("RobotAccountRepo — list / rotateBearer / revoke (org-scoped)", () => {
  it("lists an org's robots newest-first and never surfaces the hashed bearer", async () => {
    await insertOrg("org-robot-order");
    await insertProject("proj-org-robot-order", "org-robot-order");
    // Neither the insertion order nor its reverse, so only a sort can pass.
    const createdAt = { "robot-A": "2026-01-02", "robot-B": "2026-01-03", "robot-C": "2026-01-01" };
    await createRobot("org-robot-order", "robot-A");
    await createRobot("org-robot-order", "robot-B");
    await createRobot("org-robot-order", "robot-C");
    await env.DB.batch(
      Object.entries(createdAt).map(([name, day]) =>
        env.DB.prepare(`UPDATE "robot_account" SET "created_at" = ? WHERE "name" = ?`).bind(
          `${day}T00:00:00Z`,
          name,
        ),
      ),
    );

    const listed = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.list({ organizationId: "org-robot-order" });
      }),
    );

    expect(listed.map((model) => model.name)).toStrictEqual(["robot-B", "robot-A", "robot-C"]);
    expect(listed.every((model) => !("bearerKeyHash" in model))).toBe(true);
  });

  it("rotateBearer re-mints the secret without touching the linked vault identity", async () => {
    const created = await createRobot("org-robot-1", "to-rotate");

    const rotated = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.rotateBearer({
          id: created.model.id,
          organizationId: "org-robot-1",
        });
      }),
    );
    expect(rotated.bearerSecret).not.toBe(created.bearerSecret);

    // Old bearer is dead; new one verifies; the vault identity link is untouched.
    const oldVerify = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.verifyBearer({ plaintext: created.bearerSecret });
      }),
    );
    expect(oldVerify).toBeNull();

    const newVerify = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.verifyBearer({ plaintext: rotated.bearerSecret });
      }),
    );
    expect(newVerify?.id).toBe(created.model.id);

    const found = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.findById({ id: created.model.id, organizationId: "org-robot-1" });
      }),
    );
    expect(found.userEncryptionKeyId).toBe(created.model.userEncryptionKeyId);
  });

  it("revoke is org-scoped: not deletable from another org, then a real revoke removes it and breaks verify", async () => {
    const created = await createRobot("org-robot-2", "to-revoke");

    const crossOrg = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* revoke(repo, created.model.id, "org-robot-1");
      }),
    );
    expect(crossOrg).toStrictEqual({ deleted: false, droppedMachineKeyIds: [] });
    const stillValid = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.verifyBearer({ plaintext: created.bearerSecret });
      }),
    );
    expect(stillValid?.id).toBe(created.model.id);

    const deleted = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* revoke(repo, created.model.id, "org-robot-2");
      }),
    );
    expect(deleted).toStrictEqual({ deleted: true, droppedMachineKeyIds: [] });

    const verifiedAfter = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* repo.verifyBearer({ plaintext: created.bearerSecret });
      }),
    );
    expect(verifiedAfter).toBeNull();

    const again = await run(
      Effect.gen(function* () {
        const repo = yield* RobotAccountRepo;
        return yield* revoke(repo, created.model.id, "org-robot-2");
      }),
    );
    expect(again.deleted).toBe(false);
  });
});
