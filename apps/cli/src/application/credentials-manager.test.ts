import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { runCommandForTest } from "../../tests/helpers/run-command";
import { credentialsCommand } from "../commands/credentials";
import { AppleAuth } from "../services/apple-auth";

describe("the credentials manager without prompts", () => {
  it.effect.each([{ args: [] }, { args: ["manager"] }])(
    "exits 2 before it does anything: credentials $args",
    ({ args }) =>
      Effect.gen(function* () {
        const result = yield* runCommandForTest(credentialsCommand, args, {
          api: Effect.die("no request expected"),
          layer: Layer.mock(AppleAuth, {
            buildRequestContext: vi.fn<AppleAuth["Service"]["buildRequestContext"]>(),
          }),
        });
        expect(result.exitCode).toBe(2);
        expect(result.envelopes).toMatchObject([
          { ok: false, error: { tag: "InteractiveProhibitedError" } },
        ]);
      }),
  );
});
