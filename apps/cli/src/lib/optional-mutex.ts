import { Effect, Semaphore } from "effect";

/**
 * Serialize `self` behind `mutex` when one is provided (parallel
 * `build --platform all` runs), pass it through untouched otherwise. Guards
 * sections two platform-build fibers must not enter together: user-tree
 * writes (app.json autoIncrement) and interactive prompts (credential setup,
 * auto-submit).
 */
export const withOptionalPermit =
  (mutex: Semaphore.Semaphore | undefined) =>
  <Value, Err, Req>(self: Effect.Effect<Value, Err, Req>): Effect.Effect<Value, Err, Req> =>
    // v4 moved the semaphore combinators off the value and into the module.
    mutex === undefined ? self : Semaphore.withPermit(mutex)(self);

/** Skip `self` in a parallel `--platform all` fiber, whose orchestrator runs it once instead. */
export const unlessParallel =
  (mutex: Semaphore.Semaphore | undefined) =>
  <Err, Req>(self: Effect.Effect<void, Err, Req>): Effect.Effect<void, Err, Req> =>
    mutex === undefined ? self : Effect.void;

/** Run `self` once per build: always when building one platform, on iOS only in `--platform all`. */
export const oncePerBuild =
  (mutex: Semaphore.Semaphore | undefined, platform: "ios" | "android") =>
  <Err, Req>(self: Effect.Effect<void, Err, Req>): Effect.Effect<void, Err, Req> =>
    mutex !== undefined && platform === "android" ? Effect.void : self;
