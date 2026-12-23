import { env } from "cloudflare:workers";
import { Effect, Result } from "effect";

import { EnvVarRepo, EnvVarRepoLive } from "../../../src/repositories/env-vars";
import { runResultWithLayerAndEnv, runWithLayerAndEnv } from "../../helpers/runtime";

import type { EnvVarListFilters, InsertParams } from "../../../src/repositories/env-vars-sql";

// ── Helpers ───────────────────────────────────────────────────────

const ORG_ID = "ev-org";
const PROJECT_ID = "ev-proj";

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, EnvVarRepo>) =>
  runWithLayerAndEnv(effect, EnvVarRepoLive, env);

const runResult = async <Ret, Err>(effect: Effect.Effect<Ret, Err, EnvVarRepo>) =>
  runResultWithLayerAndEnv(effect, EnvVarRepoLive, env);

const insertWithRevision = (params: InsertParams) =>
  Effect.gen(function* () {
    const repo = yield* EnvVarRepo;
    return yield* repo.insertWithRevision(params);
  });

const addRevision = (params: Parameters<EnvVarRepo["Service"]["addRevision"]>[0]) =>
  Effect.gen(function* () {
    const repo = yield* EnvVarRepo;
    return yield* repo.addRevision(params);
  });

const list = (filters: EnvVarListFilters) =>
  Effect.gen(function* () {
    const repo = yield* EnvVarRepo;
    return yield* repo.list(filters);
  });

const upsertDescription = (params: Parameters<EnvVarRepo["Service"]["upsertDescription"]>[0]) =>
  Effect.gen(function* () {
    const repo = yield* EnvVarRepo;
    return yield* repo.upsertDescription(params);
  });

const deleteById = (id: string) =>
  Effect.gen(function* () {
    const repo = yield* EnvVarRepo;
    return yield* repo.deleteById({ id });
  });

const upsertMany = (entries: readonly InsertParams[], projectId: string | null = null) =>
  EnvVarRepo.use((repo) =>
    repo.upsertMany({ organizationId: ORG_ID, projectId, createdByUserId: null, entries }),
  );

const revision = (id: string): InsertParams["revision"] => ({
  id,
  valueCiphertext: `cipher-${id}`,
  wrappedDek: `dek-${id}`,
  vaultVersion: 1,
});

const globalInsert = (key: string, revisionId: string): InsertParams => ({
  organizationId: ORG_ID,
  projectId: null,
  scope: "global",
  environment: "production",
  key,
  visibility: "plaintext",
  createdByUserId: null,
  revision: revision(revisionId),
});

const countRevisions = async (envVarId: string) =>
  env.DB.prepare(`SELECT COUNT(*) AS total FROM "env_var_revisions" WHERE "env_var_id" = ?`)
    .bind(envVarId)
    .first<{ total: number }>();

const revisionsOf = async (envVarId: string) => {
  const { results } = await env.DB.prepare(
    `SELECT "id", "revision_number" AS "number" FROM "env_var_revisions" WHERE "env_var_id" = ? ORDER BY "revision_number"`,
  )
    .bind(envVarId)
    .all<{ id: string; number: number }>();
  return results;
};

const variablesNamed = async (key: string) => {
  const { items } = await run(
    list({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      scope: "all",
      search: key,
      limit: 1000,
      offset: 0,
    }),
  );
  return items;
};

const repeat = <Item>(count: number, item: (index: number) => Item) =>
  Array.from({ length: count }, (_, index) => item(index));

// ── Setup ─────────────────────────────────────────────────────────

beforeAll(async () => {
  await env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(ORG_ID, "Env Var Org", "env-var-org", "2026-01-01T00:00:00Z")
    .run();
  await env.DB.prepare(
    `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(PROJECT_ID, ORG_ID, "Env Var Project", "env-var-project", "2026-01-01T00:00:00Z")
    .run();
});

// ── Tests ─────────────────────────────────────────────────────────

describe("EnvVarRepo — D1 integration (Kysely + session)", () => {
  it("inserts an env var with its first revision atomically", async () => {
    const model = await run(insertWithRevision(globalInsert("API_URL", "rev-1")));

    expect(model).toMatchObject({
      organizationId: ORG_ID,
      projectId: null,
      scope: "global",
      environment: "production",
      key: "API_URL",
      visibility: "plaintext",
      currentRevisionId: "rev-1",
      revisionNumber: 1,
      revisionCount: 1,
    });

    const revisions = await countRevisions(model.id);
    expect(revisions?.total).toBe(1);
  });

  it("lists the inserted env var with its active revision metadata", async () => {
    const { items } = await run(
      list({ organizationId: ORG_ID, scope: "global", limit: 50, offset: 0 }),
    );

    const found = items.find((item) => item.key === "API_URL");
    expect(found).toBeDefined();
    expect(found).toMatchObject({ revisionNumber: 1, revisionCount: 1, scope: "global" });
  });

  it("fails with Conflict on a duplicate (scope, key, environment)", async () => {
    const result = await runResult(insertWithRevision(globalInsert("API_URL", "rev-dup")));

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({
        _tag: "Conflict",
        message: `Variable "API_URL" already exists for this environment in this organization`,
      });
    }
  });

  it("appends a revision, advances the pointer, and bumps the count", async () => {
    const created = await run(insertWithRevision(globalInsert("TOKEN", "rev-a")));

    const updated = await run(
      addRevision({
        id: created.id,
        createdByUserId: null,
        visibility: "sensitive",
        revision: revision("rev-b"),
      }),
    );

    expect(updated).toMatchObject({
      currentRevisionId: "rev-b",
      revisionNumber: 2,
      revisionCount: 2,
      visibility: "sensitive",
    });
    const revisions = await countRevisions(created.id);
    expect(revisions?.total).toBe(2);
  });

  it("fails NotFound when adding a revision to a missing env var", async () => {
    const result = await runResult(
      addRevision({ id: "does-not-exist", createdByUserId: null, revision: revision("rev-x") }),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({ _tag: "NotFound" });
    }
  });

  it("shares label/description across a variable's environments", async () => {
    await run(
      insertWithRevision({ ...globalInsert("DOC_KEY", "doc-prod"), environment: "production" }),
    );
    await run(
      insertWithRevision({ ...globalInsert("DOC_KEY", "doc-dev"), environment: "development" }),
    );

    const saved = await run(
      upsertDescription({
        organizationId: ORG_ID,
        scope: "global",
        projectId: null,
        key: "DOC_KEY",
        label: "Docs key",
        description: "What it does",
      }),
    );
    expect(saved).toMatchObject({ label: "Docs key", description: "What it does" });

    // The documentation is keyed by (scope, key), so it joins onto BOTH the
    // production and development rows of the same variable.
    const { items } = await run(
      list({ organizationId: ORG_ID, scope: "global", limit: 50, offset: 0 }),
    );
    const rows = items.filter((item) => item.key === "DOC_KEY");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.label).toBe("Docs key");
      expect(row.description).toBe("What it does");
    }
  });

  it("merges partial documentation updates (undefined keeps, null clears)", async () => {
    await run(
      upsertDescription({
        organizationId: ORG_ID,
        scope: "global",
        projectId: null,
        key: "DOC_KEY",
        label: "Seed label",
        description: "Seed description",
      }),
    );

    // Omitting `label` leaves it; passing `description` overwrites just that field.
    const afterDescOnly = await run(
      upsertDescription({
        organizationId: ORG_ID,
        scope: "global",
        projectId: null,
        key: "DOC_KEY",
        description: "New description",
      }),
    );
    expect(afterDescOnly).toMatchObject({ label: "Seed label", description: "New description" });

    // Passing null clears a field.
    const afterClear = await run(
      upsertDescription({
        organizationId: ORG_ID,
        scope: "global",
        projectId: null,
        key: "DOC_KEY",
        label: null,
      }),
    );
    expect(afterClear).toMatchObject({ label: null, description: "New description" });
  });

  it("keeps project and global documentation for the same key separate", async () => {
    await run(insertWithRevision(globalInsert("SHARED_KEY", "shared-global")));
    await run(
      insertWithRevision({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        scope: "project",
        environment: "production",
        key: "SHARED_KEY",
        visibility: "plaintext",
        createdByUserId: null,
        revision: revision("shared-project"),
      }),
    );

    await run(
      upsertDescription({
        organizationId: ORG_ID,
        scope: "global",
        projectId: null,
        key: "SHARED_KEY",
        label: "Global label",
      }),
    );
    await run(
      upsertDescription({
        organizationId: ORG_ID,
        scope: "project",
        projectId: PROJECT_ID,
        key: "SHARED_KEY",
        label: "Project label",
      }),
    );

    const { items } = await run(
      list({ organizationId: ORG_ID, projectId: PROJECT_ID, scope: "all", limit: 50, offset: 0 }),
    );
    const globalRow = items.find((item) => item.key === "SHARED_KEY" && item.scope === "global");
    const projectRow = items.find((item) => item.key === "SHARED_KEY" && item.scope === "project");
    expect(globalRow?.label).toBe("Global label");
    expect(projectRow?.label).toBe("Project label");
  });

  it("deletes an env var and fails NotFound when it is absent", async () => {
    const created = await run(insertWithRevision(globalInsert("TO_DELETE", "rev-del")));

    await run(deleteById(created.id));

    const remaining = await env.DB.prepare(`SELECT "id" FROM "env_vars" WHERE "id" = ?`)
      .bind(created.id)
      .first<{ id: string }>();
    expect(remaining).toBeNull();

    const result = await runResult(deleteById(created.id));
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({ _tag: "NotFound" });
    }
  });

  it("numbers concurrent updates of one variable one after another", async () => {
    const { id } = await run(insertWithRevision(globalInsert("CONTENDED", "contended-0")));

    await Promise.all(
      repeat(5, async (index) =>
        run(
          addRevision({
            id,
            createdByUserId: null,
            revision: revision(`contended-${index + 1}`),
          }),
        ),
      ),
    );

    const revisions = await revisionsOf(id);
    expect(revisions.map(({ number }) => number)).toStrictEqual([1, 2, 3, 4, 5, 6]);
  });

  it("keeps the newest 10 revisions", async () => {
    const { id } = await run(insertWithRevision(globalInsert("PRUNED", "pruned-1")));
    const other = await run(insertWithRevision(globalInsert("PRUNED_OTHER", "pruned-other")));

    for (const number of repeat(11, (index) => index + 2)) {
      // eslint-disable-next-line no-await-in-loop -- the order of the revisions is what the test reads back
      await run(addRevision({ id, createdByUserId: null, revision: revision(`pruned-${number}`) }));
    }

    const revisions = await revisionsOf(id);
    expect(revisions.map(({ number }) => number)).toStrictEqual(repeat(10, (index) => index + 3));
    await expect(revisionsOf(other.id)).resolves.toHaveLength(1);
  });

  it("fails with Conflict when the same sealed value is stored twice", async () => {
    const { id } = await run(insertWithRevision(globalInsert("RESENT", "resent-1")));
    const resend = addRevision({ id, createdByUserId: null, revision: revision("resent-2") });
    await run(resend);

    const update = await runResult(resend);
    expect(Result.isFailure(update) ? update.failure : update).toMatchObject({ _tag: "Conflict" });
    const imported = await runResult(upsertMany([globalInsert("RESENT", "resent-2")]));
    expect(Result.isFailure(imported) ? imported.failure : imported).toMatchObject({
      _tag: "Conflict",
    });
    await expect(revisionsOf(id)).resolves.toHaveLength(2);
  });

  it("finds a term longer than a LIKE pattern may be, and takes _ literally", async () => {
    const long = `LONG_${"SEGMENT_".repeat(8)}KEY`;
    await run(insertWithRevision(globalInsert(`${long}_SUFFIX`, "long-1")));
    await run(insertWithRevision(globalInsert("WILDXCARD", "wild-1")));

    await expect(variablesNamed(long.toLowerCase())).resolves.toHaveLength(1);
    await expect(variablesNamed("wild_card")).resolves.toHaveLength(0);
  });
});

describe("EnvVarRepo.upsertMany", () => {
  const entry = (
    key: string,
    revisionId: string,
    visibility: InsertParams["visibility"] = "plaintext",
  ): InsertParams => ({ ...globalInsert(key, revisionId), visibility });

  it("creates and updates a full import in one batch", async () => {
    const keys = repeat(300, (index) => `FULL_${index}`);
    await run(upsertMany(keys.map((key) => entry(key, `${key}-1`))));
    await run(upsertMany(keys.map((key) => entry(key, `${key}-2`, "sensitive"))));

    const items = await variablesNamed("FULL_");
    expect(items).toHaveLength(300);
    for (const item of items) {
      expect(item).toMatchObject({
        currentRevisionId: `${item.key}-2`,
        revisionNumber: 2,
        revisionCount: 2,
        visibility: "sensitive",
      });
    }
  });

  it("stores nothing when one entry fails", async () => {
    await run(insertWithRevision(entry("TAKEN", "atomic-taken")));

    const result = await runResult(
      upsertMany([entry("ATOMIC_NEW", "atomic-new"), entry("ATOMIC_BAD", "atomic-taken")]),
    );

    expect(Result.isFailure(result) ? result.failure : result).toMatchObject({ _tag: "Conflict" });
    await expect(variablesNamed("ATOMIC_")).resolves.toHaveLength(0);
  });

  it("lets two imports of the same new variable both succeed", async () => {
    await Promise.all(
      repeat(2, async (index) => run(upsertMany([entry("RACED", `raced-${index}`)]))),
    );

    const [variable, ...rest] = await variablesNamed("RACED");
    expect(rest).toHaveLength(0);
    expect(variable).toMatchObject({ revisionNumber: 2, revisionCount: 2 });
  });

  it("writes a project's variable, not the global one with the same key", async () => {
    await run(upsertMany([entry("SCOPED", "scoped-global")]));
    await run(upsertMany([entry("SCOPED", "scoped-project-1")], PROJECT_ID));
    await run(upsertMany([entry("SCOPED", "scoped-project-2")], PROJECT_ID));

    const items = await variablesNamed("SCOPED");
    expect(
      items.map(({ scope, currentRevisionId, revisionNumber }) => ({
        scope,
        currentRevisionId,
        revisionNumber,
      })),
    ).toStrictEqual([
      { scope: "project", currentRevisionId: "scoped-project-2", revisionNumber: 2 },
      { scope: "global", currentRevisionId: "scoped-global", revisionNumber: 1 },
    ]);
  });

  it("keeps the newest 10 revisions of every entry", async () => {
    for (const number of repeat(12, (index) => index + 1)) {
      // eslint-disable-next-line no-await-in-loop -- the order of the revisions is what the test reads back
      await run(
        upsertMany([entry("KEPT_A", `kept-a-${number}`), entry("KEPT_B", `kept-b-${number}`)]),
      );
    }

    const items = await variablesNamed("KEPT_");
    expect(
      items.map(({ revisionNumber, revisionCount }) => [revisionNumber, revisionCount]),
    ).toStrictEqual([
      [12, 10],
      [12, 10],
    ]);
  });

  // The handler checks the environment first, so this is what a rename or delete
  // that lands between that check and the write runs into.
  it("stores nothing in an environment that is gone", async () => {
    const intoStaging = (key: string): InsertParams => ({
      ...globalInsert(key, `gone-${key}`),
      environment: "staging",
    });
    const kept = globalInsert("GONE_KEPT", "gone-kept");
    const conflict = { _tag: "Conflict", message: expect.stringContaining("renamed or deleted") };

    const created = await runResult(insertWithRevision(intoStaging("GONE_ONE")));
    expect(Result.isFailure(created) && created.failure).toMatchObject(conflict);
    const imported = await runResult(upsertMany([kept, intoStaging("GONE_TWO")]));
    expect(Result.isFailure(imported) && imported.failure).toMatchObject(conflict);

    await expect(variablesNamed("GONE_")).resolves.toStrictEqual([]);
    await expect(
      env.DB.prepare(
        `SELECT count(*) AS total FROM "env_var_revisions" WHERE "id" LIKE 'gone-%'`,
      ).first(),
    ).resolves.toStrictEqual({ total: 0 });

    await env.DB.prepare(
      `INSERT INTO "environments" ("id", "organization_id", "name", "created_at") VALUES ('ev-staging', ?, 'staging', '2026-01-01T00:00:00Z')`,
    )
      .bind(ORG_ID)
      .run();
    await run(upsertMany([kept, intoStaging("GONE_TWO")]));
    await expect(variablesNamed("GONE_")).resolves.toMatchObject([
      { key: "GONE_KEPT", environment: "production" },
      { key: "GONE_TWO", environment: "staging" },
    ]);
  });
});
