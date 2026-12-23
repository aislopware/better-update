import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { CliRuntime } from "../services/cli-runtime";
import { VersionCheck } from "../services/version-check";
import { bootstrapVersionCheck, refreshVersionCacheIfStale } from "./version-notifier";

// By default a newer cached version is available and the cache is fresh, so what
// varies is whether the upgrade notice is emitted. The notice goes
// to stderr (Console.error), never stdout, so it cannot corrupt the JSON
// envelope — but EAS suppresses it under --json/CI and so do we (P4).

interface VersionConfig {
  readonly cachedLatest: string | undefined;
  readonly fetchLatest: string | undefined;
  readonly cacheStale?: boolean;
}

const DEFAULT_VERSION_CONFIG: VersionConfig = { cachedLatest: "9.9.9", fetchLatest: undefined };

const makeVersionCheckLayer = (
  config: VersionConfig = DEFAULT_VERSION_CONFIG,
  refreshCache: Effect.Effect<void> = Effect.void,
) =>
  Layer.succeed(VersionCheck, {
    cachedLatest: Effect.succeed(config.cachedLatest),
    cacheStale: Effect.succeed(config.cacheStale ?? false),
    fetchLatest: Effect.succeed(config.fetchLatest),
    refreshCache,
  });

const makeRuntimeLayer = (optedOut: boolean) =>
  Layer.succeed(CliRuntime, {
    argv: [],
    platform: "darwin",
    cwd: Effect.succeed("/"),
    getEnv: (name: string) =>
      Effect.succeed(
        name === "BETTER_UPDATE_DISABLE_UPDATE_NOTIFIER" && optedOut ? "1" : undefined,
      ),
    homeDirectory: Effect.succeed("/home/test"),
    userName: Effect.succeed("test"),
    commandEnvironment: () => Effect.succeed({}),
    setExitCode: () => Effect.void,
  });

const run = async (
  options: Parameters<typeof bootstrapVersionCheck>[2],
  optedOut = false,
  versionConfig: VersionConfig = DEFAULT_VERSION_CONFIG,
  spawnRefresh: () => void = () => undefined,
): Promise<void> =>
  Effect.runPromise(
    bootstrapVersionCheck("1.0.0", spawnRefresh, options).pipe(
      Effect.provide(
        Layer.mergeAll(makeVersionCheckLayer(versionConfig), makeRuntimeLayer(optedOut)),
      ),
    ),
  );

describe("bootstrapVersionCheck upgrade notice", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it.effect("emits the notice (stderr) when a newer version exists and not quiet", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () => run({ quiet: false }));
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain("Update available");
    }),
  );

  it.effect("emits the notice when options is omitted (default human behavior)", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () => run(undefined));
      expect(errorSpy).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("suppresses the notice when quiet (--json / --non-interactive / CI)", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () => run({ quiet: true }));
      expect(errorSpy).not.toHaveBeenCalled();
    }),
  );

  it.effect("emits nothing when the user opted out, regardless of quiet", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () => run({ quiet: false }, true));
      expect(errorSpy).not.toHaveBeenCalled();
    }),
  );

  it.effect("emits the notice on a cold cache via a foreground fetch (first run)", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () =>
        run({ quiet: false }, false, { cachedLatest: undefined, fetchLatest: "9.9.9" }),
      );
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain("Update available");
    }),
  );

  it.effect("stays silent when the cold-cache foreground fetch fails (offline)", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () =>
        run({ quiet: false }, false, { cachedLatest: undefined, fetchLatest: undefined }),
      );
      expect(errorSpy).not.toHaveBeenCalled();
    }),
  );

  it.effect.each([
    { cacheStale: true, quiet: false, optedOut: false, spawns: 1 },
    // The notice must be warm for the next human run, also when CI runs first.
    { cacheStale: true, quiet: true, optedOut: false, spawns: 1 },
    { cacheStale: false, quiet: false, optedOut: false, spawns: 0 },
    { cacheStale: true, quiet: false, optedOut: true, spawns: 0 },
  ])(
    "spawns $spawns refresh(es): stale $cacheStale, quiet $quiet, opted out $optedOut",
    ({ cacheStale, quiet, optedOut, spawns }) =>
      Effect.gen(function* () {
        const spawnRefresh = vi.fn<() => void>();
        yield* Effect.promise(async () =>
          run({ quiet }, optedOut, { ...DEFAULT_VERSION_CONFIG, cacheStale }, spawnRefresh),
        );
        expect(spawnRefresh).toHaveBeenCalledTimes(spawns);
      }),
  );
});

describe("the detached cache refresh", () => {
  it.effect.each([
    { cacheStale: true, optedOut: false, refreshes: 1 },
    { cacheStale: false, optedOut: false, refreshes: 0 },
    { cacheStale: true, optedOut: true, refreshes: 0 },
  ])(
    "refreshes $refreshes time(s): stale $cacheStale, opted out $optedOut",
    ({ cacheStale, optedOut, refreshes }) => {
      const refresh = vi.fn<() => void>();
      return Effect.gen(function* () {
        yield* refreshVersionCacheIfStale;
        expect(refresh).toHaveBeenCalledTimes(refreshes);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            makeVersionCheckLayer({ ...DEFAULT_VERSION_CONFIG, cacheStale }, Effect.sync(refresh)),
            makeRuntimeLayer(optedOut),
          ),
        ),
      );
    },
  );
});
