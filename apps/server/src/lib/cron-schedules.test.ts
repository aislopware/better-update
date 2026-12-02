import { readFileSync } from "node:fs";
import path from "node:path";

import { GC_CRON, REPLICA_HEARTBEAT_CRON } from "./cron-schedules";

// cloudflare.config.ts is loaded by Node and cannot import this module, so it
// repeats the schedules; handleScheduled dispatches on these exact strings.
describe("cron schedules", () => {
  const config = readFileSync(
    path.resolve(import.meta.dirname, "../../cloudflare.config.ts"),
    "utf8",
  );

  it.each([GC_CRON, REPLICA_HEARTBEAT_CRON])("%s is a trigger in cloudflare.config.ts", (cron) => {
    expect(config).toContain(`triggers.scheduled({ schedule: "${cron}" })`);
  });
});
