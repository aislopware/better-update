import { MAX_REPLICA_LAG_MS, isReplicaFresh } from "./replica-freshness";

describe(isReplicaFresh, () => {
  const now = 1_800_000_000_000;

  it("trusts a replica whose beat is within the allowed lag", () => {
    expect(isReplicaFresh(now - 61_000, now)).toBe(true);
    expect(isReplicaFresh(now - MAX_REPLICA_LAG_MS, now)).toBe(true);
  });

  it("distrusts a replica past the allowed lag", () => {
    expect(isReplicaFresh(now - MAX_REPLICA_LAG_MS - 1, now)).toBe(false);
  });

  it("distrusts the seed value and a missing heartbeat", () => {
    expect(isReplicaFresh(0, now)).toBe(false);
    expect(isReplicaFresh(null, now)).toBe(false);
  });
});
