import { Clock, Effect } from "effect";

import { provideCloudflareEnv } from "../cloudflare/context";
import { ReplicaHeartbeatRepo, ReplicaHeartbeatRepoLive } from "../repositories/replica-heartbeat";

/** Stamp the replica clock on the primary (writes always land there). */
export const handleReplicaHeartbeat = async (env: Env): Promise<void> =>
  Effect.runPromise(
    provideCloudflareEnv(
      Effect.gen(function* () {
        const repo = yield* ReplicaHeartbeatRepo;
        yield* repo.beat(yield* Clock.currentTimeMillis);
      }).pipe(Effect.provide(ReplicaHeartbeatRepoLive)),
      env,
    ),
  );
