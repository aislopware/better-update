import { it } from "@effect/vitest";
import { Effect } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { importTesters } from "./testflight-testers";

const createTester = vi.hoisted(() => vi.fn<(ctx: unknown, input: unknown) => Promise<unknown>>());

vi.mock(import("@expo/apple-utils"), async (importOriginal) => {
  const original = await importOriginal();
  original.default.BetaTester.createAsync = createTester as never;
  return original;
});

const ctx = { token: "test-jwt" } as RequestContext;
const row = (name: string) => ({
  email: `${name}@example.com`,
  firstName: name,
  lastName: "Tester",
});

beforeEach(() => {
  createTester.mockReset();
});

describe(importTesters, () => {
  it.effect("adds each tester to the group with a request of its own", () =>
    Effect.gen(function* () {
      createTester.mockResolvedValue({});
      const results = yield* importTesters(ctx, "group-1", [row("a"), row("b")]);
      expect(createTester.mock.calls.map(([, input]) => input)).toStrictEqual([
        { betaGroupId: "group-1", ...row("a") },
        { betaGroupId: "group-1", ...row("b") },
      ]);
      expect(results).toStrictEqual([
        { email: "a@example.com", result: "ASSIGNED", errors: [] },
        { email: "b@example.com", result: "ASSIGNED", errors: [] },
      ]);
    }),
  );

  it.effect("reports a refused tester and adds the others", () =>
    Effect.gen(function* () {
      createTester.mockRejectedValueOnce(new Error("already a tester")).mockResolvedValue({});
      const results = yield* importTesters(ctx, "group-1", [row("a"), row("b")]);
      expect(results).toStrictEqual([
        { email: "a@example.com", result: "FAILED", errors: ["already a tester"] },
        { email: "b@example.com", result: "ASSIGNED", errors: [] },
      ]);
    }),
  );

  it.effect("fails when Apple refuses every tester", () =>
    Effect.gen(function* () {
      createTester.mockRejectedValue(new Error("not allowed"));
      const error = yield* Effect.flip(importTesters(ctx, "group-1", [row("a"), row("b")]));
      expect(error.message).toBe("not allowed");
    }),
  );
});
