import { env } from "cloudflare:workers";
import { Effect, Result } from "effect";

import { WebhookRepo, WebhookRepoLive } from "../../../src/repositories/webhooks";
import { runResultWithLayerAndEnv, runWithLayerAndEnv } from "../../helpers/runtime";

// ── Helpers ───────────────────────────────────────────────────────

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, WebhookRepo>) =>
  runWithLayerAndEnv(effect, WebhookRepoLive, env);

const runResult = async <Ret, Err>(effect: Effect.Effect<Ret, Err, WebhookRepo>) =>
  runResultWithLayerAndEnv(effect, WebhookRepoLive, env);

const insertWebhook = async (
  id: string,
  orgId: string,
  opts?: { enabled?: number; events?: string },
) =>
  env.DB.prepare(
    `INSERT INTO "webhooks" ("id", "organization_id", "project_id", "name", "url", "secret", "events", "enabled", "created_at", "updated_at") VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      orgId,
      `Webhook ${id}`,
      `https://example.com/${id}`,
      "secret-abc",
      opts?.events ?? JSON.stringify(["update.published"]),
      opts?.enabled ?? 1,
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00Z",
    )
    .run();

// ── Setup ─────────────────────────────────────────────────────────

beforeAll(async () => {
  const insertOrg = env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  );
  await env.DB.batch(
    ["wh-org", "wh-other-org", "wh-list-org"].map((id) =>
      insertOrg.bind(id, `Org ${id}`, id, "2026-01-01T00:00:00Z"),
    ),
  );
  await insertWebhook("wh-1", "wh-org");
  await insertWebhook("wh-other", "wh-other-org");
});

// ── Tests ─────────────────────────────────────────────────────────

describe("WebhookRepo — D1 integration (Kysely + session)", () => {
  it("inserts a webhook and reads every column back", async () => {
    const webhook = {
      id: "wh-inserted",
      organizationId: "wh-org",
      projectId: null,
      name: "Inserted Hook",
      url: "https://example.com/inserted",
      secret: "inserted-secret",
      events: ["build.completed"],
      enabled: false,
      createdAt: "2026-02-01T00:00:00Z",
      updatedAt: "2026-02-02T00:00:00Z",
    };
    const stored = await run(
      Effect.gen(function* () {
        const repo = yield* WebhookRepo;
        yield* repo.insert(webhook);
        return yield* repo.findById({ id: webhook.id });
      }),
    );
    expect(stored).toStrictEqual(webhook);
  });

  it("listByOrg returns only the org's own webhooks", async () => {
    await insertWebhook("wh-list-1", "wh-list-org");
    await insertWebhook("wh-list-2", "wh-list-org", { enabled: 0 });
    const list = await run(
      Effect.gen(function* () {
        const repo = yield* WebhookRepo;
        return yield* repo.listByOrg({ organizationId: "wh-list-org" });
      }),
    );
    expect(list.map((webhook) => webhook.id).toSorted()).toStrictEqual(["wh-list-1", "wh-list-2"]);
  });

  it("findById returns the mapped model", async () => {
    const webhook = await run(
      Effect.gen(function* () {
        const repo = yield* WebhookRepo;
        return yield* repo.findById({ id: "wh-1" });
      }),
    );
    expect(webhook).toMatchObject({
      id: "wh-1",
      organizationId: "wh-org",
      enabled: true,
      events: ["update.published"],
    });
  });

  it("findById fails with NotFound for an unknown id", async () => {
    const result = await runResult(
      Effect.gen(function* () {
        const repo = yield* WebhookRepo;
        return yield* repo.findById({ id: "wh-missing" });
      }),
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({ _tag: "NotFound" });
    }
  });

  it("update patches fields and returns the updated model", async () => {
    const updated = await run(
      Effect.gen(function* () {
        const repo = yield* WebhookRepo;
        return yield* repo.update({
          id: "wh-1",
          name: "Renamed Hook",
          enabled: false,
          updatedAt: "2026-03-01T00:00:00Z",
        });
      }),
    );
    expect(updated).toMatchObject({ id: "wh-1", name: "Renamed Hook", enabled: false });
  });

  it("delete removes the row and returns the deleted count", async () => {
    await insertWebhook("wh-deleted", "wh-org");
    const result = await run(
      Effect.gen(function* () {
        const repo = yield* WebhookRepo;
        return yield* repo.delete({ id: "wh-deleted", organizationId: "wh-org" });
      }),
    );
    expect(result).toStrictEqual({ deleted: 1 });
    const row = await env.DB.prepare(`SELECT "id" FROM "webhooks" WHERE "id" = ?`)
      .bind("wh-deleted")
      .first();
    expect(row).toBeNull();
  });

  it("delete leaves another org's webhook alone", async () => {
    const { result, kept } = await run(
      Effect.gen(function* () {
        const repo = yield* WebhookRepo;
        const deletion = yield* repo.delete({ id: "wh-other", organizationId: "wh-org" });
        return { result: deletion, kept: yield* repo.findById({ id: "wh-other" }) };
      }),
    );
    expect(result).toStrictEqual({ deleted: 0 });
    expect(kept.organizationId).toBe("wh-other-org");
  });
});
