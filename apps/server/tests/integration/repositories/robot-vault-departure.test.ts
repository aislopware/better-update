import { env } from "cloudflare:workers";
import { Layer } from "effect";

import type { Effect } from "effect";

import { CryptoServiceLive } from "../../../src/cloudflare/crypto-service";
import { ProjectRepo, ProjectRepoLive } from "../../../src/repositories/projects";
import { RobotAccountRepo, RobotAccountRepoLive } from "../../../src/repositories/robot-accounts";
import { auditEntryFor } from "../../helpers/audit-entry";
import { runWithLayerAndEnv } from "../../helpers/runtime";

const REPOS = Layer.merge(
  ProjectRepoLive,
  RobotAccountRepoLive.pipe(Layer.provide(CryptoServiceLive)),
);

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, ProjectRepo | RobotAccountRepo>) =>
  runWithLayerAndEnv(effect, REPOS, env);

const NOW = "2026-01-01T00:00:00.000Z";

/** An organization with both vaults and two projects, named after `org`. */
const seedOrg = async (org: string) =>
  env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?1, ?1, ?1, ?2)`,
    ).bind(org, NOW),
    env.DB.prepare(
      `INSERT INTO "org_vaults" ("organization_id", "env_vault_cutover_at") VALUES (?, ?)`,
    ).bind(org, NOW),
    ...["one", "two"].map((name) =>
      env.DB.prepare(
        `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?1, ?2, ?3, ?3, ?4)`,
      ).bind(`${org}-${name}`, org, name, NOW),
    ),
  ]);

/** A robot whose machine key holds a wrap in each of the given vaults. */
const seedRobot = async (
  org: string,
  project: "one" | "two",
  name: string,
  vaults: readonly ("credentials" | "env")[],
) => {
  const { model } = await run(
    RobotAccountRepo.use((repo) =>
      repo.create({
        organizationId: org,
        name,
        projectId: `${org}-${project}`,
        role: "developer",
        publicKey: `age1${org}-${name}`,
        fingerprint: `SHA256:${org}-${name}`,
      }),
    ),
  );
  const keyId = String(model.userEncryptionKeyId);
  if (vaults.includes("credentials")) {
    await env.DB.prepare(
      `INSERT INTO "org_vault_key_wraps" ("organization_id", "vault_version", "user_encryption_key_id", "wrapped_key") VALUES (?, 1, ?, 'wrap')`,
    )
      .bind(org, keyId)
      .run();
  }
  if (vaults.includes("env")) {
    await env.DB.prepare(
      `INSERT INTO "org_env_vault_key_wraps" ("organization_id", "env_vault_version", "recipient_kind", "recipient_id", "wrapped_key") VALUES (?, 1, 'machine', ?, 'wrap')`,
    )
      .bind(org, keyId)
      .run();
  }
  return { id: model.id, keyId };
};

/** Who can still open the vaults, and which vault waits for a rotation. */
const vaultState = async (org: string) => {
  const [credentials, envVault, vault, revoked] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT "user_encryption_key_id" AS "id" FROM "org_vault_key_wraps" WHERE "organization_id" = ?`,
    ).bind(org),
    env.DB.prepare(
      `SELECT "recipient_id" AS "id" FROM "org_env_vault_key_wraps" WHERE "organization_id" = ?`,
    ).bind(org),
    env.DB.prepare(
      `SELECT "rotation_pending", "rotation_pending_reason", "env_rotation_pending", "env_rotation_pending_reason" FROM "org_vaults" WHERE "organization_id" = ?`,
    ).bind(org),
    env.DB.prepare(
      `SELECT "id" FROM "user_encryption_keys" WHERE "organization_id" = ? AND "revoked_at" IS NOT NULL ORDER BY "id"`,
    ).bind(org),
  ]);
  return {
    credentials: credentials?.results.map((row) => row["id"]),
    env: envVault?.results.map((row) => row["id"]),
    vault: vault?.results[0],
    revoked: revoked?.results.map((row) => row["id"]),
  };
};

const NOT_PENDING = {
  rotation_pending: 0,
  rotation_pending_reason: null,
  env_rotation_pending: 0,
  env_rotation_pending_reason: null,
};

const byText = (left: string, right: string) => left.localeCompare(right);

const revoke = async (id: string, organizationId: string) =>
  run(
    RobotAccountRepo.use((repo) =>
      repo.revoke({
        id,
        organizationId,
        audit: auditEntryFor(organizationId, {
          action: "robotAccount.delete",
          resourceType: "robotAccount",
          resourceId: id,
        }),
      }),
    ),
  );

describe("vault access of a deleted robot", () => {
  it("revoke drops both wraps, revokes the key and flags both vaults", async () => {
    await seedOrg("rvd-both");
    const gone = await seedRobot("rvd-both", "one", "gone", ["credentials", "env"]);
    const kept = await seedRobot("rvd-both", "one", "kept", ["credentials", "env"]);

    const result = await revoke(gone.id, "rvd-both");

    expect(result).toStrictEqual({ deleted: true, droppedMachineKeyIds: [gone.keyId] });
    await expect(vaultState("rvd-both")).resolves.toStrictEqual({
      credentials: [kept.keyId],
      env: [kept.keyId],
      vault: {
        rotation_pending: 1,
        rotation_pending_reason: `robot-revoke:${gone.id}`,
        env_rotation_pending: 1,
        env_rotation_pending_reason: `robot-revoke:${gone.id}`,
      },
      revoked: [gone.keyId],
    });
  });

  it("revoke flags only the vault that held a wrap", async () => {
    await seedOrg("rvd-env");
    const robot = await seedRobot("rvd-env", "one", "env-only", ["env"]);

    await revoke(robot.id, "rvd-env");

    const state = await vaultState("rvd-env");
    expect(state.vault).toStrictEqual({
      ...NOT_PENDING,
      env_rotation_pending: 1,
      env_rotation_pending_reason: `robot-revoke:${robot.id}`,
    });
  });

  it("revoke of a robot without vault access flags nothing", async () => {
    await seedOrg("rvd-none");
    const robot = await seedRobot("rvd-none", "one", "no-access", []);

    const result = await revoke(robot.id, "rvd-none");

    expect(result).toStrictEqual({ deleted: true, droppedMachineKeyIds: [] });
    const state = await vaultState("rvd-none");
    expect(state.vault).toStrictEqual(NOT_PENDING);
    expect(state.revoked).toStrictEqual([robot.keyId]);
  });

  it("revoke from another organization changes nothing", async () => {
    await seedOrg("rvd-mine");
    await seedOrg("rvd-other");
    const robot = await seedRobot("rvd-mine", "one", "safe", ["credentials", "env"]);

    const result = await revoke(robot.id, "rvd-other");

    expect(result).toStrictEqual({ deleted: false, droppedMachineKeyIds: [] });
    await expect(vaultState("rvd-mine")).resolves.toStrictEqual({
      credentials: [robot.keyId],
      env: [robot.keyId],
      vault: NOT_PENDING,
      revoked: [],
    });
  });

  it("deleting a project ends the access of every robot in it, and of no other", async () => {
    await seedOrg("rvd-project");
    const first = await seedRobot("rvd-project", "one", "first", ["credentials"]);
    const second = await seedRobot("rvd-project", "one", "second", ["env"]);
    const other = await seedRobot("rvd-project", "two", "other", ["credentials", "env"]);

    const result = await run(
      ProjectRepo.use((repo) =>
        repo.delete({ id: "rvd-project-one", organizationId: "rvd-project" }),
      ),
    );

    const dropped = [first.keyId, second.keyId].toSorted(byText);
    expect(result.droppedMachineKeyIds.toSorted(byText)).toStrictEqual(dropped);
    await expect(vaultState("rvd-project")).resolves.toStrictEqual({
      credentials: [other.keyId],
      env: [other.keyId],
      vault: {
        rotation_pending: 1,
        rotation_pending_reason: "project-delete:rvd-project-one",
        env_rotation_pending: 1,
        env_rotation_pending_reason: "project-delete:rvd-project-one",
      },
      revoked: dropped,
    });
    const robots = await env.DB.prepare(
      `SELECT "id" FROM "robot_account" WHERE "organization_id" = 'rvd-project'`,
    ).all();
    expect(robots.results).toStrictEqual([{ id: other.id }]);
  });
});
