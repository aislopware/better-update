import { it } from "@effect/vitest";
import { Effect } from "effect";

import { CryptoServiceLive } from "../cloudflare/crypto-service";
import {
  collectServableUpdates,
  isSameForEveryDevice,
  resolveUpdateRollout,
} from "./update-rollout";

// Pre-computed hash fractions (SHA-256, deterministic):
//   HashToFraction("update-1", "client-c")  ≈ 0.2048  → below 0.50 (in 50% rollout)
//   HashToFraction("update-1", "client-a")  ≈ 0.7523  → above 0.50 (not in 50% rollout)
//   HashToFraction("update-0", "device-5")  ≈ 0.0313  → below 0.30 (in 30% rollout)
//   HashToFraction("update-0", "client-a")  ≈ 0.3240  → above 0.30 (not in 30% rollout)

const candidate = (id: string, rollout: number) => ({ id, rollout_percentage: rollout });

const withCrypto = Effect.provide(CryptoServiceLive);

describe(collectServableUpdates, () => {
  it("returns all updates that remain servable through a partial rollout chain", () => {
    expect(
      collectServableUpdates([
        candidate("latest-canary", 50),
        candidate("previous-stable", 100),
        candidate("older-stable", 100),
      ]),
    ).toStrictEqual([candidate("latest-canary", 50), candidate("previous-stable", 100)]);
  });

  it("skips reverted updates and keeps searching until a fully rolled out fallback", () => {
    expect(
      collectServableUpdates([
        candidate("latest-reverted", 0),
        candidate("previous-reverted", 0),
        candidate("stable", 100),
      ]),
    ).toStrictEqual([candidate("stable", 100)]);
  });

  it("returns an empty array when no candidate is servable", () => {
    expect(collectServableUpdates([candidate("latest-reverted", 0)])).toStrictEqual([]);
  });
});

describe(isSameForEveryDevice, () => {
  const latestAndPrevious = (...rollouts: readonly number[]) =>
    rollouts.map((rollout, index) => candidate(`update-${index}`, rollout));

  it.each([
    { rollouts: [100], expected: true },
    { rollouts: [100, 100], expected: true },
    // Never reached: the first one is served to every device.
    { rollouts: [100, 50], expected: true },
    { rollouts: [100, 0], expected: true },
    { rollouts: [0, 100], expected: true },
    { rollouts: [50, 100], expected: false },
    { rollouts: [0, 50], expected: false },
    // Falls through to an older update that is not among the candidates.
    { rollouts: [0, 0], expected: false },
    { rollouts: [], expected: false },
  ])("$rollouts -> $expected", ({ rollouts, expected }) => {
    expect(isSameForEveryDevice(latestAndPrevious(...rollouts))).toBe(expected);
  });
});

describe(resolveUpdateRollout, () => {
  it.effect("returns null for empty candidates", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout([], "client-c");
      expect(result).toBeNull();
    }).pipe(withCrypto),
  );

  it.effect("single candidate at 100% resolves immediately", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout([candidate("update-1", 100)], "client-c");
      expect(result).toStrictEqual({ resolved: true, update: candidate("update-1", 100) });
    }).pipe(withCrypto),
  );

  it.effect("latest at 0% with previous at 100% resolves to previous", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout(
        [candidate("update-1", 0), candidate("update-0", 100)],
        "client-c",
      );
      expect(result).toStrictEqual({ resolved: true, update: candidate("update-0", 100) });
    }).pipe(withCrypto),
  );

  it.effect("latest at 0% with no previous returns no-update", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout([candidate("update-1", 0)], "client-c");
      expect(result).toStrictEqual({ resolved: false, needsFallbackQuery: false });
    }).pipe(withCrypto),
  );

  it.effect("latest at 0% with previous at 0% needs fallback query", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout(
        [candidate("update-1", 0), candidate("update-0", 0)],
        "client-c",
      );
      expect(result).toStrictEqual({ resolved: false, needsFallbackQuery: true });
    }).pipe(withCrypto),
  );

  it.effect("latest at 50%, device in rollout resolves to latest", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout([candidate("update-1", 50)], "client-c");
      expect(result).toStrictEqual({ resolved: true, update: candidate("update-1", 50) });
    }).pipe(withCrypto),
  );

  it.effect("latest at 50%, device not in rollout, previous at 100% resolves to previous", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout(
        [candidate("update-1", 50), candidate("update-0", 100)],
        "client-a",
      );
      expect(result).toStrictEqual({ resolved: true, update: candidate("update-0", 100) });
    }).pipe(withCrypto),
  );

  it.effect("latest at 50%, device not in rollout, no previous returns no-update", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout([candidate("update-1", 50)], "client-a");
      expect(result).toStrictEqual({ resolved: false, needsFallbackQuery: false });
    }).pipe(withCrypto),
  );

  it.effect("latest at 50%, no easClientId falls back to previous", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout(
        [candidate("update-1", 50), candidate("update-0", 100)],
        undefined,
      );
      expect(result).toStrictEqual({ resolved: true, update: candidate("update-0", 100) });
    }).pipe(withCrypto),
  );

  it.effect("latest at 50%, no easClientId, previous at 30% serves previous directly", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout(
        [candidate("update-1", 50), candidate("update-0", 30)],
        undefined,
      );
      expect(result).toStrictEqual({ resolved: true, update: candidate("update-0", 30) });
    }).pipe(withCrypto),
  );

  it.effect("latest at 50%, no easClientId, no previous returns no-update", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout([candidate("update-1", 50)], undefined);
      expect(result).toStrictEqual({ resolved: false, needsFallbackQuery: false });
    }).pipe(withCrypto),
  );

  it.effect("latest at 50%, device not in rollout, previous at 0% needs fallback query", () =>
    Effect.gen(function* () {
      const result = yield* resolveUpdateRollout(
        [candidate("update-1", 50), candidate("update-0", 0)],
        "client-a",
      );
      expect(result).toStrictEqual({ resolved: false, needsFallbackQuery: true });
    }).pipe(withCrypto),
  );

  it.effect(
    "latest at 50%, device not in rollout, previous at 30%, device in prev resolves to previous",
    () =>
      Effect.gen(function* () {
        const result = yield* resolveUpdateRollout(
          [candidate("update-1", 50), candidate("update-0", 30)],
          "device-5",
        );
        expect(result).toStrictEqual({ resolved: true, update: candidate("update-0", 30) });
      }).pipe(withCrypto),
  );

  it.effect(
    "latest at 50%, device not in rollout, previous at 30%, device not in prev needs fallback query",
    () =>
      Effect.gen(function* () {
        const result = yield* resolveUpdateRollout(
          [candidate("update-1", 50), candidate("update-0", 30)],
          "client-a",
        );
        expect(result).toStrictEqual({ resolved: false, needsFallbackQuery: true });
      }).pipe(withCrypto),
  );
});

describe("rollout bucketing distribution", () => {
  // SHA-256 over `${updateId}:${clientId}` is deterministic, so these counts are
  // fixed, not flaky. Property under test: a rollout percentage splits a large
  // client population into roughly that share — uniform hashing, with no systemic
  // bias toward the in- or out-of-rollout bucket. A broken byte extraction or
  // comparison would skew the share far past the ±0.05 band.
  const POPULATION = 2000;
  const clientIds = Array.from({ length: POPULATION }, (_, index) => `eas-client-${index}`);

  const inRolloutShare = (percentage: number) =>
    Effect.gen(function* () {
      const decisions = yield* Effect.all(
        clientIds.map((clientId) =>
          resolveUpdateRollout([candidate("update-dist", percentage)], clientId),
        ),
      );
      const inRollout = decisions.filter((decision) => decision?.resolved === true).length;
      return inRollout / POPULATION;
    }).pipe(withCrypto);

  // This is the repo's heaviest unit test: 10,000 deterministic SHA-256 hashes
  // (POPULATION 2000 × 5 percentages) routed through the Effect runtime + real
  // CryptoServiceLive. In isolation it runs in ~0.3s, but `bun run test` fans all
  // 18 packages' suites out in parallel via turbo, starving this CPU-bound test
  // and pushing it past vitest's default 5s per-test timeout (a contention flake,
  // not a logic failure). Raise the budget so CPU contention can't fail it.
  it.effect(
    "splits the population proportionally across rollout percentages",
    () =>
      Effect.gen(function* () {
        for (const percentage of [10, 25, 50, 75, 90]) {
          const share = yield* inRolloutShare(percentage);
          expect(share).toBeCloseTo(percentage / 100, 1);
        }
      }),
    30_000,
  );

  it.effect("assigns each client a stable bucket on repeated evaluation", () =>
    Effect.gen(function* () {
      const first = yield* resolveUpdateRollout([candidate("update-1", 50)], "client-a");
      const second = yield* resolveUpdateRollout([candidate("update-1", 50)], "client-a");
      expect(second).toStrictEqual(first);
    }).pipe(withCrypto),
  );
});
