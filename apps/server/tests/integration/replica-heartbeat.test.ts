import { env } from "cloudflare:workers";

import { handleScheduled } from "../../src/handlers/scheduled";
import { GC_CRON, REPLICA_HEARTBEAT_CRON } from "../../src/lib/cron-schedules";

const readBeat = async () =>
  env.DB.prepare(`SELECT "beat_at" FROM "replica_heartbeat" WHERE "id" = 1`).first<number>(
    "beat_at",
  );

describe("replica heartbeat cron", () => {
  afterEach(async () => {
    await env.DB.prepare(`UPDATE "replica_heartbeat" SET "beat_at" = 0 WHERE "id" = 1`).run();
  });

  it("stamps the replica clock on the every-minute cron", async () => {
    const before = Date.now();
    await handleScheduled(env, REPLICA_HEARTBEAT_CRON);
    await expect(readBeat()).resolves.toBeGreaterThanOrEqual(before);
  });

  it("ignores a cron it has no tasks for", async () => {
    await handleScheduled(env, "*/5 * * * *");
    await expect(readBeat()).resolves.toBe(0);
  });

  it("leaves it alone on the daily GC cron", async () => {
    await handleScheduled(env, GC_CRON);
    await expect(readBeat()).resolves.toBe(0);
  });
});
