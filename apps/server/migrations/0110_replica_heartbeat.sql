-- A one-row clock for read replicas. A cron rewrites "beat_at" (epoch ms) on
-- the primary every minute. The manifest route reads its channel from the
-- nearest replica and reads this row in the same query: a beat older than the
-- allowed lag means that replica is behind, and the request is answered from
-- the primary instead. That bounds how long a rollback or delete can stay
-- invisible to a device polling through a lagging replica.
--
-- Seeded at 0 (always stale) so every manifest request reads the primary until
-- the first beat lands, which is what the route did before this table existed.
--
-- Additive for clients: nothing but the server reads or writes it.
CREATE TABLE "replica_heartbeat" (
  "id"      INTEGER PRIMARY KEY CHECK ("id" = 1),
  "beat_at" INTEGER NOT NULL
);

INSERT INTO "replica_heartbeat" ("id", "beat_at") VALUES (1, 0);
