/**
 * How far behind the primary a read replica may be before the manifest route
 * stops trusting it. The heartbeat is written every minute, so a healthy
 * replica's beat is at most ~60 s old plus its replication lag; past this, the
 * request reads the primary. It is also the worst-case delay before a rollback
 * or delete reaches a device polling through a lagging replica.
 */
export const MAX_REPLICA_LAG_MS = 150_000;

/** Whether a replica whose last seen heartbeat is `beatAtMs` may answer at `nowMs`. */
export const isReplicaFresh = (beatAtMs: number | null, nowMs: number): boolean =>
  Boolean(beatAtMs) && nowMs - Number(beatAtMs) <= MAX_REPLICA_LAG_MS;
