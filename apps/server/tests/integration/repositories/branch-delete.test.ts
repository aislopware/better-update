import { env } from "cloudflare:workers";
import { Effect } from "effect";

import { makeD1Session, provideCloudflareEnv } from "../../../src/cloudflare/context";
import { buildBranchMapping } from "../../../src/domain/branch-mapping";
import { BranchRepo, BranchRepoLive } from "../../../src/repositories/branches";
import { runWithLayerAndEnv } from "../../helpers/runtime";

const suffix = crypto.randomUUID().slice(0, 8);
const projectId = `proj-bd-${suffix}`;
const main = `main-bd-${suffix}`;
const next = `next-bd-${suffix}`;

const remove = async (id: string) =>
  runWithLayerAndEnv(
    BranchRepo.use((repo) => repo.delete({ id })).pipe(Effect.result),
    BranchRepoLive,
    env,
  );

const startRollout = async (branchId: string) =>
  env.DB.prepare(`UPDATE "channels" SET "branch_mapping_json" = ? WHERE "project_id" = ?`)
    .bind(
      buildBranchMapping({
        newBranchId: branchId,
        oldBranchId: main,
        percentage: 10,
        salt: suffix,
      }),
      projectId,
    )
    .run();

const endRollout = async () =>
  env.DB.prepare(`UPDATE "channels" SET "branch_mapping_json" = NULL WHERE "project_id" = ?`)
    .bind(projectId)
    .run();

const updatesOf = async (branchId: string) =>
  env.DB.prepare(`SELECT COUNT(*) AS "total" FROM "updates" WHERE "branch_id" = ?`)
    .bind(branchId)
    .first<number>("total");

describe("BranchRepo.delete", () => {
  beforeAll(async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, 'Org', ?, '2026-01-01')`,
      ).bind(`org-bd-${suffix}`, `bd-org-${suffix}`),
      env.DB.prepare(
        `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, 'Project', ?, '2026-01-01T00:00:00.000Z')`,
      ).bind(projectId, `org-bd-${suffix}`, `bd-app-${suffix}`),
      ...[main, next].map((id) =>
        env.DB.prepare(
          `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z')`,
        ).bind(id, projectId, id),
      ),
      env.DB.prepare(
        `INSERT INTO "updates" ("id", "branch_id", "group_id", "platform", "runtime_version", "message", "created_at") VALUES (?, ?, 'group', 'ios', '1.0.0', 'update', '2026-01-01T00:00:00.000Z')`,
      ).bind(`update-bd-${suffix}`, next),
      env.DB.prepare(
        `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "created_at") VALUES (?, ?, 'production', ?, '2026-01-01T00:00:00.000Z')`,
      ).bind(`channel-bd-${suffix}`, projectId, main),
    ]);
  });

  it("keeps a rollout target together with its updates", async () => {
    await startRollout(next);
    await expect(remove(next)).resolves.toMatchObject({ failure: { _tag: "Conflict" } });
    await expect(updatesOf(next)).resolves.toBe(1);
  });

  it("keeps the target of a rollout that starts while the branch is being deleted", async () => {
    await endRollout();
    const session = makeD1Session(env);
    const batch = session.batch.bind(session);
    vi.spyOn(session, "batch").mockImplementationOnce(async (statements) => {
      await startRollout(next);
      return batch(statements);
    });
    const deleted = await Effect.runPromise(
      BranchRepo.use((repo) => repo.delete({ id: next })).pipe(
        Effect.result,
        Effect.provide(BranchRepoLive),
        (effect) => provideCloudflareEnv(effect, env, session),
      ),
    );

    expect(deleted).toMatchObject({ failure: { _tag: "Conflict" } });
    await expect(updatesOf(next)).resolves.toBe(1);
  });

  it("deletes it once the rollout is over, and only once", async () => {
    await endRollout();
    await expect(remove(next)).resolves.toMatchObject({ _tag: "Success" });
    await expect(updatesOf(next)).resolves.toBe(0);
    await expect(remove(next)).resolves.toMatchObject({ failure: { _tag: "NotFound" } });
  });
});
