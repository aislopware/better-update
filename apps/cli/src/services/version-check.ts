import path from "node:path";

import { isRecord } from "@better-update/type-guards";
import { FileSystem, Context, Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { pickLatestCliVersion, releasesApiUrl } from "../lib/distribution";
import { CliRuntime } from "./cli-runtime";

const CACHE_TTL_MS = 5 * 60 * 1000;
const REFRESH_TIMEOUT_MS = 3000;
// Tighter bound for the cold-cache foreground probe — it blocks the user's
// first command, so it must give up fast and fall back to the background refresh.
const FOREGROUND_TIMEOUT_MS = 1500;

interface VersionCacheEntry {
  readonly latest: string;
  readonly checkedAt: number;
}

export class VersionCheck extends Context.Service<
  VersionCheck,
  {
    readonly cachedLatest: Effect.Effect<string | undefined>;
    readonly cacheStale: Effect.Effect<boolean>;
    readonly fetchLatest: Effect.Effect<string | undefined>;
    readonly refreshCache: Effect.Effect<void>;
  }
>()("cli/VersionCheck") {}

export const VersionCheckLive = Layer.effect(
  VersionCheck,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const httpClient = yield* HttpClient.HttpClient;
    const runtime = yield* CliRuntime;
    const homeDirectory = yield* runtime.homeDirectory;
    const cacheDir = path.join(homeDirectory, ".better-update");
    const cacheFile = path.join(cacheDir, "version-check.json");

    const readCache: Effect.Effect<VersionCacheEntry | undefined> = Effect.gen(function* () {
      const content = yield* fs.readFileString(cacheFile).pipe(Effect.orElseSucceed(() => ""));
      if (content.length === 0) {
        return undefined;
      }
      const parsed = yield* Effect.try({
        try: (): unknown => JSON.parse(content),
        catch: () => "parse-error" as const,
      }).pipe(Effect.orElseSucceed(() => undefined));
      if (
        isRecord(parsed) &&
        typeof parsed["latest"] === "string" &&
        typeof parsed["checkedAt"] === "number"
      ) {
        return {
          latest: parsed["latest"],
          checkedAt: parsed["checkedAt"],
        } satisfies VersionCacheEntry;
      }
      return undefined;
    });

    const fetchAndCache = (timeoutMs: number): Effect.Effect<string | undefined> =>
      Effect.gen(function* () {
        const request = HttpClientRequest.get(releasesApiUrl()).pipe(
          HttpClientRequest.setHeader("accept", "application/vnd.github+json"),
        );
        const response = yield* httpClient.execute(request);
        if (response.status < 200 || response.status >= 300) {
          return undefined;
        }
        const latest = pickLatestCliVersion(yield* response.json);
        if (latest === undefined) {
          return undefined;
        }
        // Best effort: a home that cannot be written must not drop the answer.
        yield* fs
          .makeDirectory(cacheDir, { recursive: true })
          .pipe(
            Effect.andThen(
              fs.writeFileString(
                cacheFile,
                `${JSON.stringify({ latest, checkedAt: Date.now() }, null, 2)}\n`,
              ),
            ),
            Effect.ignore,
          );
        return latest;
      }).pipe(
        Effect.timeout(timeoutMs),
        Effect.catch(() => Effect.succeed(undefined)),
      );

    return {
      cachedLatest: readCache.pipe(Effect.map((entry) => entry?.latest)),
      cacheStale: readCache.pipe(
        Effect.map((entry) => {
          if (!entry) {
            return true;
          }
          const elapsed = Date.now() - entry.checkedAt;
          return elapsed < 0 || elapsed > CACHE_TTL_MS;
        }),
      ),
      // Bounded foreground probe for a cold cache — lets the very first run remind.
      fetchLatest: fetchAndCache(FOREGROUND_TIMEOUT_MS),
      // Background warm-up for the next run; its value is irrelevant to this run.
      refreshCache: fetchAndCache(REFRESH_TIMEOUT_MS).pipe(Effect.asVoid),
    };
  }),
);
