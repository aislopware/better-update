import { Effect } from "effect";

import { reapProjects } from "../application/ota-reaper";
import { sweepUnlinkedAssets } from "../application/update-storage";
import { provideCloudflareEnv } from "../cloudflare/context";
import { computeCutoff, parseRetentionDays } from "../domain/gc-utils";
import { ServerInfrastructureLayer } from "../infrastructure-layer";
import { JsonLoggerLayer, structuredLog } from "../middleware/logging";

import type { ServerInfrastructure } from "../infrastructure-layer";

const provideGcLayer = <Success, Failure>(
  effect: Effect.Effect<Success, Failure, ServerInfrastructure>,
  env: Env,
) =>
  effect.pipe(
    Effect.provide(ServerInfrastructureLayer),
    Effect.provide(JsonLoggerLayer),
    (program) => provideCloudflareEnv(program, env),
  );

// Scheduled OTA retention GC. Analogous to build-gc.ts but for update rows,
// their R2 assets, and orphaned/stale bsdiff patch blobs.
//
// The asset sweep goes first: the per-project reaps can use up D1's query limit
// per invocation, and after them it would then never run. It is bounded itself,
// and collects what this run's reaped updates leave behind on the next run.
export const handleOtaGc = async (env: Env): Promise<void> => {
  const cutoff = computeCutoff(parseRetentionDays(env.UPDATE_RETENTION_DAYS));
  const patchCutoff = computeCutoff(parseRetentionDays(env.PATCH_RETENTION_DAYS));

  const program = Effect.gen(function* () {
    const assets = yield* sweepUnlinkedAssets.pipe(
      Effect.map((assetsDeleted) => ({ assetsDeleted, assetSweepFailed: false })),
      Effect.catchCause((cause) =>
        Effect.logError("OTA GC asset sweep failed", cause).pipe(
          Effect.as({ assetsDeleted: 0, assetSweepFailed: true }),
        ),
      ),
    );
    const projects = yield* reapProjects({ cutoff, patchCutoff });
    return { ...assets, ...projects };
  });

  const result = await Effect.runPromise(provideGcLayer(program, env));
  const failed =
    result.assetSweepFailed ||
    result.projectListFailed ||
    result.updateProjectsFailed > 0 ||
    result.patchProjectsFailed > 0;

  if (
    failed ||
    result.updatesDeleted > 0 ||
    result.assetsDeleted > 0 ||
    result.patchesDeleted > 0
  ) {
    structuredLog(failed ? "warn" : "info", "OTA GC cleanup complete", result);
  }
};
