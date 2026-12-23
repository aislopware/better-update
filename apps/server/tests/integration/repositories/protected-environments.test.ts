import { env } from "cloudflare:workers";
import { Effect, Layer, Result } from "effect";

import { EnvironmentRepo, EnvironmentRepoLive } from "../../../src/repositories/environments";
import {
  ProtectedEnvironmentRepo,
  ProtectedEnvironmentRepoLive,
} from "../../../src/repositories/protected-environments";
import { runResultWithLayerAndEnv } from "../../helpers/runtime";

const ORG = "org-protected-env";
const NOW = "2026-01-01T00:00:00.000Z";
const REPOS = Layer.merge(EnvironmentRepoLive, ProtectedEnvironmentRepoLive);

const run = async <Ret, Err>(
  effect: Effect.Effect<Ret, Err, EnvironmentRepo | ProtectedEnvironmentRepo>,
) => runResultWithLayerAndEnv(effect, REPOS, env);

const protect = (environment: string) =>
  ProtectedEnvironmentRepo.use((repo) =>
    repo.protect({ organizationId: ORG, environment, createdAt: NOW }),
  );

const unprotect = (environment: string) =>
  ProtectedEnvironmentRepo.use((repo) => repo.unprotect({ organizationId: ORG, environment }));

const rename = (oldName: string, newName: string) =>
  EnvironmentRepo.use((repo) => repo.rename({ organizationId: ORG, oldName, newName }));

const remove = (name: string) =>
  EnvironmentRepo.use((repo) => repo.deleteByName({ organizationId: ORG, name }));

const protectedNames = async () => {
  const names = await run(
    ProtectedEnvironmentRepo.use((repo) => repo.listByOrg({ organizationId: ORG })),
  );
  return Result.isSuccess(names) ? [...names.success].toSorted() : [];
};

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM "organization" WHERE "id" = ?`).bind(ORG),
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?1, ?1, ?1, ?2)`,
    ).bind(ORG, NOW),
    env.DB.prepare(
      `INSERT INTO "environments" ("id", "organization_id", "name", "created_at") VALUES ('pe-staging', ?, 'staging', ?)`,
    ).bind(ORG, NOW),
  ]);
});

describe("protection of an environment", () => {
  it("protects and unprotects a built-in and a stored environment, any number of times", async () => {
    await run(Effect.all([protect("preview"), protect("staging"), protect("staging")]));
    await expect(protectedNames()).resolves.toStrictEqual(["preview", "staging"]);

    const twice = await run(
      Effect.all([unprotect("preview"), unprotect("staging"), unprotect("staging")]),
    );
    expect(Result.isSuccess(twice)).toBe(true);
    await expect(protectedNames()).resolves.toStrictEqual([]);
  });

  // The handler looks the environment up first; these land after that.
  it.each([
    ["renamed", rename("staging", "qa")],
    ["deleted", remove("staging")],
  ])("does not claim to protect an environment that was %s meanwhile", async (_case, change) => {
    const result = await run(change.pipe(Effect.andThen(protect("staging"))));
    expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "NotFound" });
    await expect(protectedNames()).resolves.toStrictEqual([]);
  });

  it("does not claim to unprotect an environment that was renamed meanwhile", async () => {
    const result = await run(
      protect("staging").pipe(
        Effect.andThen(rename("staging", "qa")),
        Effect.andThen(unprotect("staging")),
      ),
    );
    expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "NotFound" });
    await expect(protectedNames()).resolves.toStrictEqual(["qa"]);
  });
});
