import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Exit, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { AuthRequiredError, FingerprintMismatchError } from "../../lib/exit-codes";
import { FingerprintError } from "../../lib/fingerprint";
import { makeInteractiveModeLayer } from "../../lib/interactive-mode";
import { makeOutputModeLayer } from "../../lib/output-mode";
import { scriptedSpawner, stubSpawner } from "../../lib/test-spawner";
import { failureError } from "../../lib/test-utils";
import { ApiClientService } from "../../services/api-client";
import { CliRuntime } from "../../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../../services/device-unlock-memo";
import { IdentityStore } from "../../services/identity-store";
import { runCompare } from "./compare";

import type { ApiClient } from "../../services/api-client";

// ── stubs ─────────────────────────────────────────────────────────

interface StubApiOptions {
  readonly builds?: Record<string, string | null>;
  readonly updates?: Record<string, string | null>;
  /** Platform of every record. */
  readonly platform?: string;
  /** Fail every lookup with this instead. */
  readonly failure?: Error;
}

const makeStubApiClient = (options: StubApiOptions): ApiClient =>
  ({
    builds: {
      get: ({ params }: { readonly params: { readonly id: string } }) =>
        options.failure === undefined
          ? Effect.succeed({
              id: params.id,
              fingerprintHash: options.builds?.[params.id] ?? null,
              platform: options.platform ?? "ios",
            })
          : Effect.fail(options.failure),
    },
    updates: {
      get: ({ params }: { readonly params: { readonly id: string } }) =>
        options.failure === undefined
          ? Effect.succeed({
              id: params.id,
              fingerprintHash: options.updates?.[params.id] ?? null,
              platform: options.platform ?? "ios",
            })
          : Effect.fail(options.failure),
    },
    "env-vars": { export: () => Effect.succeed({ items: [] }) },
  }) as unknown as ApiClient;

const apiLayer = (options: StubApiOptions): Layer.Layer<ApiClientService> =>
  Layer.succeed(ApiClientService, {
    get: Effect.succeed(makeStubApiClient(options)),
    exchangeOneTimeToken: () => Effect.succeed("token"),
    listOrganizations: Effect.succeed([]),
    setActiveOrganization: () => Effect.void,
  });

const cliRuntimeLayer = (cwd = "/project"): Layer.Layer<CliRuntime> =>
  Layer.succeed(CliRuntime, {
    cwd: Effect.succeed(cwd),
    getEnv: () => Effect.succeed(undefined),
    commandEnvironment: (overrides = {}) => Effect.succeed(overrides),
  } as unknown as CliRuntime["Service"]);

const localFingerprint = (hash: string) => stubSpawner(JSON.stringify({ hash, sources: [] }));

/** Hashes to the platform and the variable `@expo/fingerprint` was started with. */
const describingFingerprint = scriptedSpawner(({ args, env }) => {
  const flag = args.indexOf("--platform");
  const platform = flag === -1 ? "combined" : args[flag + 1];
  const variant = env["APP_VARIANT"];
  return {
    stdout: JSON.stringify({
      hash: variant === undefined ? platform : `${platform}-${variant}`,
      sources: [],
    }),
  };
});

// The merged stub layer provides every service runCompare requires, so providing it
// collapses the residual requirement to `never` with no cast.
const provide = (
  options: StubApiOptions,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  cwd?: string,
) =>
  Effect.provide(
    Layer.mergeAll(
      NodeServices.layer,
      apiLayer(options),
      cliRuntimeLayer(cwd),
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      makeInteractiveModeLayer(false),
      makeOutputModeLayer(false),
      DeviceUnlockMemoLive,
      Layer.succeed(IdentityStore, {
        load: Effect.sync(() => null),
        save: () => Effect.void,
        clear: Effect.void,
      }),
    ),
  );

// ── tests ─────────────────────────────────────────────────────────

const EMPTY_ARGS = {
  hash: undefined,
  "build-id": [],
  "update-id": [],
  platform: undefined,
  environment: undefined,
  profile: undefined,
} as const;

describe(runCompare, () => {
  it.effect("two build ids with equal hashes -> matched, no error", () =>
    Effect.gen(function* () {
      const result = yield* runCompare({
        ...EMPTY_ARGS,
        "build-id": ["b1", "b2"],
      }).pipe(provide({ builds: { b1: "abc", b2: "abc" } }, localFingerprint("local")));
      expect(result.matched).toBe(true);
      expect(result.side1.hash).toBe("abc");
      expect(result.side2.hash).toBe("abc");
    }),
  );

  it.effect("two build ids with differing hashes -> FingerprintMismatchError (exit 1)", () =>
    Effect.gen(function* () {
      const exit = yield* runCompare({
        ...EMPTY_ARGS,
        "build-id": ["b1", "b2"],
      }).pipe(
        provide({ builds: { b1: "aaa", b2: "bbb" } }, localFingerprint("local")),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(FingerprintMismatchError);
        expect(error!.message).toContain("Only the hashes are recorded");
      }
    }),
  );

  it.effect("build id with a null fingerprint hash -> FingerprintError", () =>
    Effect.gen(function* () {
      const exit = yield* runCompare({
        ...EMPTY_ARGS,
        "build-id": ["b1", "b2"],
      }).pipe(provide({ builds: { b1: null, b2: "bbb" } }, localFingerprint("local")), Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(FingerprintError);
        expect(error!.message).toContain("no recorded fingerprint hash");
      }
    }),
  );

  it.effect.each([{ flag: "build-id" }, { flag: "update-id" }])(
    "a refused login while resolving --$flag keeps its own error",
    ({ flag }) =>
      Effect.gen(function* () {
        const refused = new AuthRequiredError({ message: "Your login is no longer valid." });
        const error = yield* runCompare({ ...EMPTY_ARGS, [flag]: ["a", "b"] }).pipe(
          provide({ failure: refused }, localFingerprint("local")),
          Effect.flip,
        );
        expect(error).toBe(refused);
      }),
  );

  it.effect("any other lookup failure -> FingerprintError naming the id", () =>
    Effect.gen(function* () {
      const error = yield* runCompare({ ...EMPTY_ARGS, "build-id": ["b1", "b2"] }).pipe(
        provide({ failure: new Error("not found") }, localFingerprint("local")),
        Effect.flip,
      );
      expect(error).toBeInstanceOf(FingerprintError);
      expect(error.message).toContain("Failed to fetch build b1");
    }),
  );

  it.effect("single build id vs local, differing -> mismatch", () =>
    Effect.gen(function* () {
      const exit = yield* runCompare({
        ...EMPTY_ARGS,
        "build-id": ["b1"],
      }).pipe(provide({ builds: { b1: "server" } }, localFingerprint("local")), Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)).toBeInstanceOf(FingerprintMismatchError);
      }
    }),
  );

  it.effect("positional hash vs local, matching -> matched", () =>
    Effect.gen(function* () {
      const result = yield* runCompare({
        ...EMPTY_ARGS,
        hash: "same",
      }).pipe(provide({}, localFingerprint("same")));
      expect(result.matched).toBe(true);
    }),
  );

  it.effect("a record is compared with the local hash of its own platform", () =>
    Effect.gen(function* () {
      const result = yield* runCompare({ ...EMPTY_ARGS, "build-id": ["b1"] }).pipe(
        provide({ builds: { b1: "android" }, platform: "android" }, describingFingerprint),
      );
      expect(result).toStrictEqual({
        side1: { label: "build b1", hash: "android" },
        side2: { label: "local project (android)", hash: "android" },
        matched: true,
      });
    }),
  );

  it.effect("a bare hash is compared with the combined one, as `generate` prints it", () =>
    Effect.gen(function* () {
      const result = yield* runCompare({ ...EMPTY_ARGS, hash: "combined" }).pipe(
        provide({}, describingFingerprint),
      );
      expect(result.side2.label).toBe("local project");
    }),
  );

  it.effect.each([
    { recorded: "android", platform: "ios", reason: "--platform ios does not match" },
    { recorded: "macos", platform: undefined, reason: "is a macos build" },
  ] as const)(
    "refuses a $recorded record with --platform $platform",
    ({ recorded, platform, reason }) =>
      Effect.gen(function* () {
        const error = yield* runCompare({ ...EMPTY_ARGS, "build-id": ["b1"], platform }).pipe(
          provide({ builds: { b1: "h" }, platform: recorded }, describingFingerprint),
          Effect.flip,
        );
        expect(error).toBeInstanceOf(FingerprintError);
        expect(error.message).toContain(reason);
      }),
  );

  it.effect("--profile hashes the local project with the profile's variables", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(path.join(tmpdir(), "fingerprint-compare-"));
      writeFileSync(
        path.join(dir, "eas.json"),
        JSON.stringify({
          projectId: "proj_example",
          build: { staging: { env: { APP_VARIANT: "staging" } } },
        }),
      );
      const compare = (profile: string | undefined) =>
        runCompare({ ...EMPTY_ARGS, "build-id": ["b1"], profile }).pipe(
          provide({ builds: { b1: "ios-staging" } }, describingFingerprint, dir),
        );
      yield* Effect.gen(function* () {
        expect((yield* compare("staging")).matched).toBe(true);
        const mismatch = yield* compare(undefined).pipe(Effect.flip);
        expect(mismatch.message).toContain("pass --environment or --profile");
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            rmSync(dir, { recursive: true, force: true });
          }),
        ),
      );
    }),
  );

  it.effect("no args -> FingerprintError (nothing to compare)", () =>
    Effect.gen(function* () {
      const exit = yield* runCompare(EMPTY_ARGS).pipe(
        provide({}, localFingerprint("local")),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(FingerprintError);
        expect(error!.message).toContain("Nothing to compare");
      }
    }),
  );

  it.effect("more than two ids -> FingerprintError", () =>
    Effect.gen(function* () {
      const exit = yield* runCompare({
        ...EMPTY_ARGS,
        "build-id": ["b1", "b2"],
        "update-id": ["u1"],
      }).pipe(
        provide({ builds: { b1: "a", b2: "b" }, updates: { u1: "c" } }, localFingerprint("l")),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(failureError(exit)).toBeInstanceOf(FingerprintError);
      }
    }),
  );
});
