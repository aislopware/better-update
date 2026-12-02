/** Daily GC sweeps (builds, OTA updates and patches). */
export const GC_CRON = "0 3 * * *";

/**
 * Every minute: the replica clock the manifest route checks replica lag
 * against (domain/replica-freshness.ts). Its period is part of that bound.
 */
export const REPLICA_HEARTBEAT_CRON = "* * * * *";
