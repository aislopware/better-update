import { it } from "@effect/vitest";
import { Effect, Result } from "effect";

import { PasskeyStepUpRepo } from "../repositories/passkey-step-up";
import { assertWebEnvStepUp, WEB_ENV_STEP_UP_TTL_MS } from "./assert-web-env-step-up";

const NOW = Date.parse("2026-06-29T00:10:00.000Z");

const repo = (record: { readonly verifiedAt: string } | null) =>
  PasskeyStepUpRepo.of({
    record: () => Effect.void,
    findBySession: () => Effect.succeed(record),
  });

const run = (
  actor: Parameters<typeof assertWebEnvStepUp>[0],
  record: { readonly verifiedAt: string } | null,
) =>
  assertWebEnvStepUp(actor, { nowMs: NOW }).pipe(
    Effect.provideService(PasskeyStepUpRepo, repo(record)),
    Effect.result,
  );

const browser = (sessionId: string | null) =>
  ({ source: "session", cliSession: false, sessionId }) as const;

describe(assertWebEnvStepUp, () => {
  it.effect.each([
    ["a CLI login", { source: "session", cliSession: true, sessionId: "s1" }],
    ["a robot", { source: "robot", cliSession: false, sessionId: null }],
  ] as const)("%s is exempt, with no step-up record", ([, actor]) =>
    Effect.gen(function* () {
      const result = yield* run(actor, null);
      expect(Result.isSuccess(result)).toBe(true);
    }),
  );

  it.effect("a browser session with a fresh step-up passes", () =>
    Effect.gen(function* () {
      const verifiedAt = new Date(NOW - WEB_ENV_STEP_UP_TTL_MS + 60_000).toISOString();
      const result = yield* run(browser("s1"), { verifiedAt });
      expect(Result.isSuccess(result)).toBe(true);
    }),
  );

  it.effect("a browser session with a stale step-up is rejected", () =>
    Effect.gen(function* () {
      const verifiedAt = new Date(NOW - WEB_ENV_STEP_UP_TTL_MS - 60_000).toISOString();
      const result = yield* run(browser("s1"), { verifiedAt });
      expect(Result.isFailure(result)).toBe(true);
    }),
  );

  it.effect("a browser session with NO step-up record is rejected", () =>
    Effect.gen(function* () {
      const result = yield* run(browser("s1"), null);
      expect(Result.isFailure(result)).toBe(true);
    }),
  );

  it.effect("a browser session with no session id is rejected (fails closed)", () =>
    Effect.gen(function* () {
      const result = yield* run(browser(null), null);
      expect(Result.isFailure(result)).toBe(true);
    }),
  );

  it.effect("an unparseable verified-at timestamp is rejected (fails closed)", () =>
    Effect.gen(function* () {
      const result = yield* run(browser("s1"), { verifiedAt: "not-a-date" });
      expect(Result.isFailure(result)).toBe(true);
    }),
  );
});
