import { it } from "@effect/vitest";
import { FileSystem, Effect, Exit, Layer } from "effect";
import { systemError } from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";

import { CliRuntime } from "../services/cli-runtime";
import { RuntimeVersionError } from "./exit-codes";
import { FingerprintError } from "./fingerprint";
import { resolveRuntimeVersion } from "./runtime-version";
import { stubSpawner } from "./test-spawner";
import { failureError } from "./test-utils";

import type { RawRuntimeVersion } from "./build-profile";
import type { FingerprintRun } from "./fingerprint";

// ── helpers ───────────────────────────────────────────────────────

/**
 * Minimal FileSystem stub exposing only `readFileString`, the single method
 * `resolveInstalledExpoSdkVersion` calls. `files` maps an absolute path to its
 * contents; any path not present fails with an ENOENT-style `NotFound` PlatformError so the
 * resolver's "expo not installed" fallback is exercised.
 */
const makeStubFileSystem = (files: Record<string, string>): FileSystem.FileSystem =>
  FileSystem.makeNoop({
    readFileString: (path) => {
      const content = files[path];
      if (content === undefined) {
        return Effect.fail(
          systemError({
            _tag: "NotFound",
            module: "FileSystem",
            method: "readFileString",
            pathOrDescriptor: path,
          }),
        );
      }
      return Effect.succeed(content);
    },
  });

const provideStubs = (files: Record<string, string> = {}) =>
  Effect.provide(
    Layer.mergeAll(
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, stubSpawner("")),
      Layer.succeed(FileSystem.FileSystem, makeStubFileSystem(files)),
      Layer.succeed(CliRuntime, {} as unknown as CliRuntime["Service"]),
    ),
  );

interface Overrides {
  readonly raw: RawRuntimeVersion | undefined;
  readonly appVersion?: string | undefined;
  readonly fingerprint?: FingerprintRun;
  readonly buildNumber?: string | undefined;
  readonly sdkVersion?: string | undefined;
}

const resolve = (overrides: Overrides) =>
  resolveRuntimeVersion({
    raw: overrides.raw,
    appVersion: overrides.appVersion,
    projectRoot: ".",
    buildNumber: overrides.buildNumber,
    sdkVersion: overrides.sdkVersion,
    fingerprint: overrides.fingerprint ?? Effect.die(new Error("the policy needs no fingerprint")),
  });

// ── tests ─────────────────────────────────────────────────────────

describe(resolveRuntimeVersion, () => {
  it.effect("returns literal string as-is", () =>
    Effect.gen(function* () {
      const result = yield* resolve({ raw: "1.2.3", appVersion: "9.9.9" }).pipe(provideStubs());
      expect(result).toBe("1.2.3");
    }),
  );

  it.effect('resolves {policy:"appVersion"} to appVersion', () =>
    Effect.gen(function* () {
      const result = yield* resolve({ raw: { policy: "appVersion" }, appVersion: "2.5.0" }).pipe(
        provideStubs(),
      );
      expect(result).toBe("2.5.0");
    }),
  );

  it.effect('policy "appVersion" defaults to 1.0.0 when expo.version is missing (EAS parity)', () =>
    Effect.gen(function* () {
      const result = yield* resolve({ raw: { policy: "appVersion" }, appVersion: undefined }).pipe(
        provideStubs(),
      );
      expect(result).toBe("1.0.0");
    }),
  );

  // ── nativeVersion ────────────────────────────────────────────────

  it.effect('resolves {policy:"nativeVersion"} -> "version(buildNumber)"', () =>
    Effect.gen(function* () {
      const result = yield* resolve({
        raw: { policy: "nativeVersion" },
        appVersion: "1.0.0",
        buildNumber: "3",
      }).pipe(provideStubs());
      expect(result).toBe("1.0.0(3)");
    }),
  );

  it.effect("nativeVersion defaults expo.version to 1.0.0 when missing (EAS parity)", () =>
    Effect.gen(function* () {
      const result = yield* resolve({
        raw: { policy: "nativeVersion" },
        appVersion: undefined,
        buildNumber: "3",
      }).pipe(provideStubs());
      expect(result).toBe("1.0.0(3)");
    }),
  );

  it.effect("nativeVersion defaults buildNumber to 1 when it is missing (EAS parity)", () =>
    Effect.gen(function* () {
      const result = yield* resolve({
        raw: { policy: "nativeVersion" },
        appVersion: "2.0.0",
        buildNumber: undefined,
      }).pipe(provideStubs());
      expect(result).toBe("2.0.0(1)");
    }),
  );

  it.effect("nativeVersion defaults both version and buildNumber when both missing", () =>
    Effect.gen(function* () {
      const result = yield* resolve({
        raw: { policy: "nativeVersion" },
        appVersion: undefined,
        buildNumber: undefined,
      }).pipe(provideStubs());
      expect(result).toBe("1.0.0(1)");
    }),
  );

  // ── sdkVersion ───────────────────────────────────────────────────

  it.effect('resolves {policy:"sdkVersion"} from config.sdkVersion verbatim -> "exposdk:<v>"', () =>
    Effect.gen(function* () {
      // An explicit expo.sdkVersion is used verbatim (matching EAS
      // getRuntimeVersionForSDKVersion), since @expo/config already reduces the
      // value it populates to `${major}.0.0`.
      const result = yield* resolve({
        raw: { policy: "sdkVersion" },
        sdkVersion: "52.0.0",
      }).pipe(provideStubs());
      expect(result).toBe("exposdk:52.0.0");
    }),
  );

  it.effect(
    "sdkVersion falls back to the installed expo package version reduced to major.0.0 (EAS parity)",
    () =>
      Effect.gen(function* () {
        // A realistic patch version (52.0.11) must reduce to 52.0.0 to match
        // @expo/config getExpoSDKVersionFromPackage — the device build reports
        // exposdk:52.0.0, not exposdk:52.0.11.
        const result = yield* resolve({
          raw: { policy: "sdkVersion" },
          sdkVersion: undefined,
        }).pipe(provideStubs({ "node_modules/expo/package.json": '{"version":"52.0.11"}' }));
        expect(result).toBe("exposdk:52.0.0");
      }),
  );

  it.effect("sdkVersion fails when neither config nor installed expo provides a version", () =>
    Effect.gen(function* () {
      const exit = yield* resolve({
        raw: { policy: "sdkVersion" },
        sdkVersion: undefined,
      }).pipe(provideStubs(), Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(RuntimeVersionError);
        expect(error!.message).toContain("Expo SDK version");
      }
    }),
  );

  // ── fingerprint ──────────────────────────────────────────────────

  it.effect('resolves {policy:"fingerprint"} to the hash of the supplied run', () =>
    Effect.gen(function* () {
      const result = yield* resolve({
        raw: { policy: "fingerprint" },
        fingerprint: Effect.succeed({ hash: "abc123", sources: [] }),
      }).pipe(provideStubs());
      expect(result).toBe("abc123");
    }),
  );

  it.effect("fails with RuntimeVersionError when the fingerprint run fails", () =>
    Effect.gen(function* () {
      const error = yield* resolve({
        raw: { policy: "fingerprint" },
        fingerprint: Effect.fail(new FingerprintError({ message: "no hash" })),
      }).pipe(provideStubs(), Effect.flip);
      expect(error).toBeInstanceOf(RuntimeVersionError);
      expect(error.message).toBe("no hash");
    }),
  );

  it.effect("runs a shared memoized fingerprint once for the RTV and the recorded hash", () =>
    Effect.gen(function* () {
      let runs = 0;
      const fingerprint = yield* Effect.cached(
        Effect.sync(() => {
          runs += 1;
          return { hash: "h1", sources: [] };
        }),
      );
      const runtimeVersion = yield* resolveRuntimeVersion({
        raw: { policy: "fingerprint" },
        appVersion: undefined,
        projectRoot: "/project",
        buildNumber: undefined,
        sdkVersion: undefined,
        fingerprint,
      }).pipe(provideStubs());
      const recorded = yield* fingerprint;
      expect([runtimeVersion, recorded.hash, runs]).toStrictEqual(["h1", "h1", 1]);
    }),
  );

  // ── misc ─────────────────────────────────────────────────────────

  it.effect("fails on an unknown policy and lists the valid policies", () =>
    Effect.gen(function* () {
      const exit = yield* resolve({ raw: { policy: "bogus" } }).pipe(provideStubs(), Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(RuntimeVersionError);
        expect(error!.message).toContain("nativeVersion");
        expect(error!.message).toContain("sdkVersion");
      }
    }),
  );

  it.effect("fails when runtimeVersion is missing entirely", () =>
    Effect.gen(function* () {
      const exit = yield* resolve({ raw: undefined, appVersion: "1.0.0" }).pipe(
        provideStubs(),
        Effect.exit,
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
