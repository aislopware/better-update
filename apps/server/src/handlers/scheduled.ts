import { GC_CRON, REPLICA_HEARTBEAT_CRON } from "../lib/cron-schedules";
import { structuredLog } from "../middleware/logging";
import { handleBuildGc } from "./build-gc";
import { handleOtaGc } from "./ota-gc";
import { handleReplicaHeartbeat } from "./replica-heartbeat";

interface ScheduledTask {
  readonly name: string;
  readonly run: () => Promise<void>;
}

// Cron fan-in. index.ts wires `ctx.waitUntil(handleScheduled(env, event.cron))`.
// The every-minute cron only stamps the replica clock; the daily one runs both
// GC programs. They are idempotent, so isolating them with allSettled means a
// failure in one never silently aborts the other — each failure is logged and
// the cron still runs the remaining program. An unknown cron runs nothing: a
// trigger whose string drifted from cron-schedules.ts must not run GC every
// minute.
const TASKS: Readonly<Record<string, (env: Env) => readonly ScheduledTask[]>> = {
  [REPLICA_HEARTBEAT_CRON]: (env) => [
    { name: "replica-heartbeat", run: async () => handleReplicaHeartbeat(env) },
  ],
  [GC_CRON]: (env) => [
    { name: "build-gc", run: async () => handleBuildGc(env) },
    { name: "ota-gc", run: async () => handleOtaGc(env) },
  ],
};

export const handleScheduled = async (env: Env, cron: string): Promise<void> => {
  const tasksFor = TASKS[cron];
  if (!tasksFor) {
    structuredLog("error", "Unknown cron trigger; nothing scheduled for it", { cron });
    return;
  }
  const tasks = tasksFor(env);

  const results = await Promise.allSettled(tasks.map(async (task) => task.run()));

  results.forEach((result, index) => {
    if (result.status === "rejected") {
      structuredLog("error", "Scheduled task failed", {
        task: tasks[index]?.name,
        error: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
    }
  });
};
