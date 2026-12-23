import { env } from "cloudflare:workers";
import { Effect, Result } from "effect";

import { EnvironmentRepo, EnvironmentRepoLive } from "../../../src/repositories/environments";
import { runResultWithLayerAndEnv, runWithLayerAndEnv } from "../../helpers/runtime";

// ── Helpers ───────────────────────────────────────────────────────

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, EnvironmentRepo>) =>
  runWithLayerAndEnv(effect, EnvironmentRepoLive, env);

const runResult = async <Ret, Err>(effect: Effect.Effect<Ret, Err, EnvironmentRepo>) =>
  runResultWithLayerAndEnv(effect, EnvironmentRepoLive, env);

const insertOrg = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, `Org ${id}`, id, "2026-01-01T00:00:00Z")
    .run();

const insertEnvironment = async (id: string, organizationId: string, name: string) =>
  env.DB.prepare(
    `INSERT INTO "environments" ("id", "organization_id", "name", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, organizationId, name, "2026-01-01T00:00:00Z")
    .run();

const insertGlobalVar = async (
  id: string,
  organizationId: string,
  key: string,
  environment: string,
) =>
  env.DB.prepare(
    `INSERT INTO "env_vars" ("id", "organization_id", "project_id", "scope", "environment", "key", "visibility") VALUES (?, ?, NULL, 'global', ?, ?, 'plaintext')`,
  )
    .bind(id, organizationId, environment, key)
    .run();

const insertProtection = async (organizationId: string, environment: string, createdAt: string) =>
  env.DB.prepare(
    `INSERT INTO "protected_environment" ("organization_id", "environment", "created_at") VALUES (?, ?, ?)`,
  )
    .bind(organizationId, environment, createdAt)
    .run();

const protectionOf = async (organizationId: string) => {
  const { results } = await env.DB.prepare(
    `SELECT "environment", "created_at" FROM "protected_environment" WHERE "organization_id" = ? ORDER BY "environment"`,
  )
    .bind(organizationId)
    .all();
  return results;
};

const rename = async (organizationId: string, oldName: string, newName: string) =>
  runResult(
    Effect.gen(function* () {
      const repo = yield* EnvironmentRepo;
      yield* repo.rename({ organizationId, oldName, newName });
    }),
  );

const deleteByName = async (organizationId: string, name: string) =>
  runResult(
    Effect.gen(function* () {
      const repo = yield* EnvironmentRepo;
      yield* repo.deleteByName({ organizationId, name });
    }),
  );

const namesOf = async (organizationId: string) => {
  const rows = await run(
    Effect.gen(function* () {
      const repo = yield* EnvironmentRepo;
      return yield* repo.listByOrg({ organizationId });
    }),
  );
  return rows.map((row) => row.name);
};

// ── Setup ─────────────────────────────────────────────────────────

beforeAll(async () => {
  await insertOrg("env-list");
  await insertOrg("env-other");
  await insertOrg("env-life");
  await insertOrg("env-iconf");
  await insertOrg("env-count");
  await insertOrg("env-rename");
  await insertOrg("env-rconf");

  // listByOrg: case-insensitive ordering + org scoping.
  await insertEnvironment("e-list-1", "env-list", "Zeta");
  await insertEnvironment("e-list-2", "env-list", "alpha");
  await insertEnvironment("e-other-1", "env-other", "shadow");

  // insert Conflict (duplicate name within the org).
  await insertEnvironment("e-iconf-1", "env-iconf", "dup");

  // countEnvVarsUsing: two vars bound to "production", one to "preview".
  await insertGlobalVar("v-count-1", "env-count", "ALPHA", "production");
  await insertGlobalVar("v-count-2", "env-count", "BETA", "production");
  await insertGlobalVar("v-count-3", "env-count", "GAMMA", "preview");

  // rename success: a protected environment no var uses, a stale protection row
  // at the new name, and an unrelated var.
  await insertEnvironment("e-rename-1", "env-rename", "staging");
  await insertProtection("env-rename", "staging", "2026-01-01T00:00:00Z");
  await insertProtection("env-rename", "released", "2025-01-01T00:00:00Z");
  await insertGlobalVar("v-rename-1", "env-rename", "API_URL", "production");

  // rename Conflict: a protected environment a var uses, and a taken name.
  await insertEnvironment("e-rconf-1", "env-rconf", "staging");
  await insertProtection("env-rconf", "staging", "2026-01-01T00:00:00Z");
  await insertGlobalVar("v-rconf-1", "env-rconf", "TOKEN", "staging");
  await insertEnvironment("e-rconf-2", "env-rconf", "unused");
  await insertProtection("env-rconf", "unused", "2026-01-01T00:00:00Z");
  // Protection left behind by an environment that is gone.
  await insertProtection("env-rconf", "missing", "2026-01-01T00:00:00Z");
});

// ── Tests ─────────────────────────────────────────────────────────

describe("EnvironmentRepo — D1 integration (Kysely + session)", () => {
  it("lists user-defined environments case-insensitively, scoped to the org", async () => {
    const rows = await run(
      Effect.gen(function* () {
        const repo = yield* EnvironmentRepo;
        return yield* repo.listByOrg({ organizationId: "env-list" });
      }),
    );

    expect(rows.map((row) => row.name)).toStrictEqual(["alpha", "Zeta"]);
    expect(rows.every((row) => row.organizationId === "env-list")).toBe(true);
  });

  it("inserts, reads back by name, then deletes an environment", async () => {
    const found = await run(
      Effect.gen(function* () {
        const repo = yield* EnvironmentRepo;
        yield* repo.insert({
          id: "e-life-1",
          organizationId: "env-life",
          name: "qa",
          createdAt: "2026-02-02T00:00:00Z",
        });
        return yield* repo.findByName({ organizationId: "env-life", name: "qa" });
      }),
    );
    expect(found).toStrictEqual({
      id: "e-life-1",
      organizationId: "env-life",
      name: "qa",
      createdAt: "2026-02-02T00:00:00Z",
    });

    const afterDelete = await runResult(
      Effect.gen(function* () {
        const repo = yield* EnvironmentRepo;
        yield* repo.deleteByName({ organizationId: "env-life", name: "qa" });
        return yield* repo.findByName({ organizationId: "env-life", name: "qa" });
      }),
    );
    expect(Result.isFailure(afterDelete)).toBe(true);
    if (Result.isFailure(afterDelete)) {
      expect(afterDelete.failure).toMatchObject({ _tag: "NotFound" });
    }
  });

  it("takes the protection of a deleted environment along", async () => {
    await insertOrg("env-delete");
    await insertEnvironment("e-delete-1", "env-delete", "qa");
    await insertEnvironment("e-delete-2", "env-delete", "staging");
    await insertProtection("env-delete", "qa", "2026-01-01T00:00:00Z");
    await insertProtection("env-delete", "staging", "2026-01-01T00:00:00Z");

    const result = await deleteByName("env-delete", "qa");

    expect(Result.isSuccess(result)).toBe(true);
    await expect(namesOf("env-delete")).resolves.toStrictEqual(["staging"]);
    await expect(protectionOf("env-delete")).resolves.toMatchObject([{ environment: "staging" }]);
  });

  // The handler counts first, so this is what a variable added after that count
  // runs into.
  it("refuses the delete and writes nothing when a var uses the environment", async () => {
    await insertOrg("env-dconf");
    await insertEnvironment("e-dconf-1", "env-dconf", "qa");
    await insertProtection("env-dconf", "qa", "2026-01-01T00:00:00Z");
    await insertGlobalVar("v-dconf-1", "env-dconf", "TOKEN", "qa");

    const result = await deleteByName("env-dconf", "qa");

    expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "Conflict" });
    await expect(namesOf("env-dconf")).resolves.toStrictEqual(["qa"]);
    await expect(protectionOf("env-dconf")).resolves.toMatchObject([{ environment: "qa" }]);
  });

  it("fails with Conflict when inserting a duplicate name in the same org", async () => {
    const result = await runResult(
      Effect.gen(function* () {
        const repo = yield* EnvironmentRepo;
        yield* repo.insert({
          id: "e-iconf-2",
          organizationId: "env-iconf",
          name: "dup",
          createdAt: "2026-02-02T00:00:00Z",
        });
      }),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({ _tag: "Conflict" });
    }
  });

  it("counts env vars (project + global) bound to an environment name", async () => {
    const count = await run(
      Effect.gen(function* () {
        const repo = yield* EnvironmentRepo;
        return yield* repo.countEnvVarsUsing({ organizationId: "env-count", name: "production" });
      }),
    );

    expect(count).toBe(2);
  });

  it("renames an unused environment and takes its protection along", async () => {
    const result = await rename("env-rename", "staging", "released");
    expect(Result.isSuccess(result)).toBe(true);

    const renamed = await env.DB.prepare(`SELECT "name" FROM "environments" WHERE "id" = ?`)
      .bind("e-rename-1")
      .first<{ name: string }>();
    expect(renamed).toStrictEqual({ name: "released" });
    await expect(protectionOf("env-rename")).resolves.toStrictEqual([
      { environment: "released", created_at: "2026-01-01T00:00:00Z" },
    ]);
  });

  // The handler counts first, so this is what a variable added after that count
  // runs into.
  it.each([
    ["a var uses the environment", "staging", "qa"],
    ["the new name is taken", "unused", "staging"],
    ["the environment is gone", "missing", "qa"],
    ["the environment is gone and the new name is taken", "missing", "staging"],
  ])("refuses the rename and writes nothing when %s", async (_case, oldName, newName) => {
    const result = await rename("env-rconf", oldName, newName);
    expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "Conflict" });

    await expect(namesOf("env-rconf")).resolves.toStrictEqual(["staging", "unused"]);
    await expect(protectionOf("env-rconf")).resolves.toMatchObject([
      { environment: "missing" },
      { environment: "staging" },
      { environment: "unused" },
    ]);
  });
});
