import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { CliRuntime } from "./cli-runtime";
import { ConfigStore } from "./config-store";
import { MinVersionCheck, MinVersionCheckLive } from "./min-version-check";

const SERVER_A = "https://a.example.com";
const SERVER_B = "https://b.example.com";

const MINUTE = 60_000;

/** One machine, with `published` naming what each reachable server requires. */
const setup = (published: Record<string, string>) => {
  const home = mkdtempSync(path.join(tmpdir(), "bu-min-version-"));
  const cacheFile = path.join(home, ".better-update", "min-cli-version.json");
  const requests: string[] = [];
  const environment = Layer.mergeAll(
    NodeFileSystem.layer,
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: "linux",
      cwd: Effect.succeed("/"),
      getEnv: () => Effect.succeed(undefined),
      homeDirectory: Effect.succeed(home),
      userName: Effect.succeed("example"),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: () => Effect.void,
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.suspend(() => {
          requests.push(request.url);
          const requireCliVersionAbove = published[new URL(request.url).origin];
          return requireCliVersionAbove === undefined
            ? Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request }),
                }),
              )
            : Effect.succeed(
                HttpClientResponse.fromWeb(request, Response.json({ requireCliVersionAbove })),
              );
        }),
      ),
    ),
  );
  return {
    requests,
    /** What the next command against `baseUrl` is held to. */
    threshold: (baseUrl: string) =>
      MinVersionCheck.pipe(
        Effect.flatMap((check) => check.requireVersionAbove),
        Effect.provide(
          MinVersionCheckLive.pipe(
            Layer.provide(
              Layer.mergeAll(
                environment,
                Layer.succeed(ConfigStore, {
                  getBaseUrl: Effect.succeed(baseUrl),
                  getWebUrl: Effect.succeed("https://example.com"),
                  getAssetCdnUrl: Effect.succeed("https://cdn.example.com"),
                }),
              ),
            ),
          ),
        ),
      ),
    writeCache: (entry: Record<string, unknown>) => {
      mkdirSync(path.dirname(cacheFile), { recursive: true });
      writeFileSync(cacheFile, JSON.stringify(entry));
    },
    /** A plain file where the CLI's directory belongs: nothing can be saved, also not by root. */
    refuseWrites: () => {
      writeFileSync(path.dirname(cacheFile), "example");
    },
    dispose: () => {
      rmSync(home, { recursive: true, force: true });
    },
  };
};

const withSetup = <Success, Failure>(
  published: Record<string, string>,
  run: (machine: ReturnType<typeof setup>) => Effect.Effect<Success, Failure>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => setup(published)),
    run,
    (machine) => Effect.sync(machine.dispose),
  );

describe("the minimum-version threshold", () => {
  it.effect("asks a server once while its answer is fresh", () =>
    withSetup({ [SERVER_A]: "1.0.0" }, ({ threshold, requests }) =>
      Effect.gen(function* () {
        expect(yield* threshold(SERVER_A)).toBe("1.0.0");
        expect(yield* threshold(SERVER_A)).toBe("1.0.0");
        expect(requests).toStrictEqual([`${SERVER_A}/api/config`]);
      }),
    ),
  );

  it.effect("holds a command to its own server's threshold", () =>
    withSetup({ [SERVER_A]: "9.0.0", [SERVER_B]: "0.0.0" }, ({ threshold }) =>
      Effect.gen(function* () {
        expect(yield* threshold(SERVER_A)).toBe("9.0.0");
        expect(yield* threshold(SERVER_B)).toBe("0.0.0");
        expect(yield* threshold(SERVER_A)).toBe("9.0.0");
      }),
    ),
  );

  it.effect("does not fall back to another server's threshold when its own is unreachable", () =>
    withSetup({ [SERVER_A]: "9.0.0" }, ({ threshold }) =>
      Effect.gen(function* () {
        expect(yield* threshold(SERVER_A)).toBe("9.0.0");
        expect(yield* threshold(SERVER_B)).toBeUndefined();
      }),
    ),
  );

  it.effect("falls back to the server's own stale threshold when it is unreachable", () =>
    withSetup({}, ({ threshold, writeCache }) =>
      Effect.gen(function* () {
        writeCache({
          baseUrl: SERVER_A,
          requireAbove: "9.0.0",
          checkedAt: Date.now() - 60 * MINUTE,
        });
        expect(yield* threshold(SERVER_A)).toBe("9.0.0");
      }),
    ),
  );

  it.effect("ignores an entry that does not say which server it came from", () =>
    withSetup({}, ({ threshold, writeCache }) =>
      Effect.gen(function* () {
        writeCache({ requireAbove: "9.0.0", checkedAt: Date.now() });
        expect(yield* threshold(SERVER_A)).toBeUndefined();
      }),
    ),
  );

  it.effect("holds a command to the answer also when it cannot be cached", () =>
    withSetup({ [SERVER_A]: "9.0.0" }, ({ threshold, refuseWrites }) =>
      Effect.gen(function* () {
        refuseWrites();
        expect(yield* threshold(SERVER_A)).toBe("9.0.0");
      }),
    ),
  );

  it.effect("asks again when the entry is from the future", () =>
    withSetup({ [SERVER_A]: "1.0.0" }, ({ threshold, writeCache }) =>
      Effect.gen(function* () {
        writeCache({
          baseUrl: SERVER_A,
          requireAbove: "9.0.0",
          checkedAt: Date.now() + 60 * MINUTE,
        });
        expect(yield* threshold(SERVER_A)).toBe("1.0.0");
      }),
    ),
  );
});
