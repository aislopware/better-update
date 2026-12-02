import { Context, Effect, Layer } from "effect";

import { kyselyDb } from "../cloudflare/db";

/** Writes the replica clock (migration 0110) that the manifest route checks replica lag against. */
export interface ReplicaHeartbeatRepository {
  readonly beat: (atMs: number) => Effect.Effect<void>;
}

export class ReplicaHeartbeatRepo extends Context.Service<
  ReplicaHeartbeatRepo,
  ReplicaHeartbeatRepository
>()("api/ReplicaHeartbeatRepo") {}

export const ReplicaHeartbeatRepoLive = Layer.succeed(ReplicaHeartbeatRepo, {
  beat: (atMs) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      // Upsert, so a missing row (a hand-wiped table) heals on the next beat.
      yield* Effect.promise(async () =>
        db
          .insertInto("replica_heartbeat")
          .values({ id: 1, beat_at: atMs })
          .onConflict((conflict) => conflict.column("id").doUpdateSet({ beat_at: atMs }))
          .execute(),
      );
    }),
});
