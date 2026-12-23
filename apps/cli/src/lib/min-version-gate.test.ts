import { it } from "@effect/vitest";
import { Effect, Layer, Result } from "effect";

import { MinVersionCheck } from "../services/min-version-check";
import { CliRetiredError, enforceMinVersion } from "./min-version-gate";

const makeLayer = (requireAbove: string | undefined) =>
  Layer.succeed(MinVersionCheck, {
    requireVersionAbove: Effect.succeed(requireAbove),
  });

const run = async (current: string, requireAbove: string | undefined) =>
  Effect.runPromise(
    enforceMinVersion(current).pipe(Effect.provide(makeLayer(requireAbove)), Effect.result),
  );

describe(enforceMinVersion, () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it.effect("blocks + prints when the current version is older than the threshold", () =>
    Effect.gen(function* () {
      const outcome = yield* Effect.promise(async () => run("1.0.0", "1.2.0"));
      const error = Result.getOrThrow(Result.flip(outcome));
      expect(error).toBeInstanceOf(CliRetiredError);
      expect(error.message).toContain("newer than 1.2.0, and this is 1.0.0");
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain("Unsupported version");
    }),
  );

  it.effect("blocks when the current version EQUALS the threshold (strict >)", () =>
    Effect.gen(function* () {
      const outcome = yield* Effect.promise(async () => run("1.2.0", "1.2.0"));
      expect(Result.isFailure(outcome)).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("allows silently when the current version is strictly newer than the threshold", () =>
    Effect.gen(function* () {
      const outcome = yield* Effect.promise(async () => run("1.2.1", "1.2.0"));
      expect(outcome).toStrictEqual(Result.void);
      expect(errorSpy).not.toHaveBeenCalled();
    }),
  );

  it.effect("fails open (allows) when the threshold cannot be resolved", () =>
    Effect.gen(function* () {
      const outcome = yield* Effect.promise(async () => run("1.0.0", undefined));
      expect(outcome).toStrictEqual(Result.void);
      expect(errorSpy).not.toHaveBeenCalled();
    }),
  );
});
