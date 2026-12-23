import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";

import { provideCloudflareEnv } from "../../src/cloudflare/context";
import { BranchRepo, BranchRepoLive } from "../../src/repositories/branches";
import { EnvVarRepo, EnvVarRepoLive } from "../../src/repositories/env-vars";
import { EnvironmentRepo, EnvironmentRepoLive } from "../../src/repositories/environments";
import { ProjectRepo, ProjectRepoLive } from "../../src/repositories/projects";

// These lookups return the right rows with or without an index, so only the
// query plan shows one that reads a whole table or every organization's rows, or
// that fetches a wide table row to count it.

const repositories = Layer.mergeAll(
  BranchRepoLive,
  EnvVarRepoLive,
  EnvironmentRepoLive,
  ProjectRepoLive,
);

const queryPlan = async (sql: string, parameters: readonly unknown[] = []) => {
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...parameters)
    .all<{ detail: string }>();
  return results.map((row) => row.detail);
};

/** The plan of every statement a repository call sends to D1. */
const repositoryPlans = async (
  effect: Effect.Effect<unknown, unknown, Layer.Success<typeof repositories>>,
) => {
  const statements: { sql: string; parameters: readonly unknown[] }[] = [];
  const session = env.DB.withSession("first-primary");
  const recorder = {
    prepare: (sql: string) => ({
      bind: (...parameters: unknown[]) => {
        statements.push({ sql, parameters });
        return session.prepare(sql).bind(...parameters);
      },
    }),
    batch: async (batch: D1PreparedStatement[]) => session.batch(batch),
  } as unknown as D1DatabaseSession;
  await Effect.runPromise(
    provideCloudflareEnv(effect.pipe(Effect.provide(repositories)), env, recorder),
  );
  return Promise.all(statements.map(async ({ sql, parameters }) => queryPlan(sql, parameters)));
};

describe("lookup indexes", () => {
  it("finds the updates that use an asset by its hash", async () => {
    // The shape of both the orphan check and the foreign key check that every
    // delete from "assets" runs.
    await expect(
      queryPlan(`SELECT "asset_hash" FROM "update_assets" WHERE "asset_hash" = ?`, ["hash"]),
    ).resolves.toStrictEqual([
      "SEARCH update_assets USING COVERING INDEX idx_update_assets_asset (asset_hash=?)",
    ]);
  });

  it("finds an update's assets through the primary key", async () => {
    await expect(
      queryPlan(`SELECT * FROM "update_assets" WHERE "update_id" = ?`, ["update"]),
    ).resolves.toStrictEqual([
      "SEARCH update_assets USING INDEX sqlite_autoindex_update_assets_1 (update_id=?)",
    ]);
  });

  it("exports variables without reading other organizations", async () => {
    const [plan] = await repositoryPlans(
      EnvVarRepo.use((repo) =>
        repo.listForExport({ organizationId: "org", projectId: "project", environment: "preview" }),
      ),
    );
    expect(plan).toStrictEqual([
      "MULTI-INDEX OR",
      "INDEX 1",
      "SEARCH e USING INDEX idx_env_vars_project_key_env (project_id=?)",
      "INDEX 2",
      "SEARCH e USING INDEX idx_env_vars_org_env (organization_id=? AND environment=?)",
      "SEARCH r USING INDEX sqlite_autoindex_env_var_revisions_1 (id=?)",
    ]);
  });

  it("counts an environment's variables within one organization", async () => {
    const [plan] = await repositoryPlans(
      EnvironmentRepo.use((repo) =>
        repo.countEnvVarsUsing({ organizationId: "org", name: "preview" }),
      ),
    );
    expect(plan).toStrictEqual([
      "SEARCH env_vars USING COVERING INDEX idx_env_vars_org_env (organization_id=? AND environment=?)",
    ]);
  });

  it("lists variables with an exact lookup for each description", async () => {
    const plans = await repositoryPlans(
      EnvVarRepo.use((repo) =>
        repo.list({
          organizationId: "org",
          projectId: "project",
          scope: "all",
          limit: 100,
          offset: 0,
        }),
      ),
    );
    const lookups = plans.flat().filter((detail) => /SEARCH d[dl] /u.test(detail));
    expect(lookups).toStrictEqual(
      ["dl", "dd"].map(
        (alias) =>
          `SEARCH ${alias} USING INDEX idx_env_var_desc_org_key (organization_id=? AND key=? AND project_id=?)`,
      ),
    );
  });

  it("counts published updates from an index alone", async () => {
    const page = { sort: "createdAt", order: "desc", limit: 20, offset: 0 } as const;
    const plans = await Promise.all([
      repositoryPlans(
        BranchRepo.use((repo) => repo.findByProject({ projectId: "project", ...page })),
      ),
      repositoryPlans(
        ProjectRepo.use((repo) => repo.findByOrg({ organizationId: "org", ...page })),
      ),
    ]);
    const counts = plans
      .flat()
      .flat()
      .filter((detail) => detail.startsWith("SEARCH updates "));
    // Two facts of a branch, one of a project.
    expect(counts).toStrictEqual(
      Array.from(
        { length: 3 },
        () => "SEARCH updates USING COVERING INDEX idx_updates_branch_published (branch_id=?)",
      ),
    );
  });
});
