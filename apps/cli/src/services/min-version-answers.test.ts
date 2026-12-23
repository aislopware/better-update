import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { CliRuntime } from "./cli-runtime";
import { ConfigStore } from "./config-store";
import { MinVersionCheck, MinVersionCheckLive } from "./min-version-check";

let home = "";

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "bu-min-version-answers-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const threshold = (answer: () => Response) =>
  MinVersionCheck.pipe(
    Effect.flatMap((check) => check.requireVersionAbove),
    Effect.provide(
      MinVersionCheckLive.pipe(
        Layer.provide(
          Layer.mergeAll(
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
                Effect.sync(() => HttpClientResponse.fromWeb(request, answer())),
              ),
            ),
            Layer.succeed(ConfigStore, {
              getBaseUrl: Effect.succeed("https://a.example.com"),
              getWebUrl: Effect.succeed("https://example.com"),
              getAssetCdnUrl: Effect.succeed("https://cdn.example.com"),
            }),
          ),
        ),
      ),
    ),
  );

// Only a proper answer of the server may block, or later unblock, the CLI.
describe("what counts as an answer of /api/config", () => {
  for (const status of [300, 404, 500]) {
    it.effect(`not a ${status}, which must not replace the cached threshold`, () =>
      Effect.gen(function* () {
        const wrong = () => Response.json({ requireCliVersionAbove: "99.0.0" }, { status });
        expect(yield* threshold(wrong)).toBeUndefined();
        expect(yield* threshold(() => Response.json({ requireCliVersionAbove: "1.0.0" }))).toBe(
          "1.0.0",
        );
      }),
    );
  }

  for (const [name, body] of [
    ["null", null],
    ["an array", ["9.0.0"]],
    ["another object", { error: "maintenance" }],
    ["a number for the version", { requireCliVersionAbove: 9 }],
  ] as const) {
    it.effect(`not ${name}: the gate stays open and nothing is cached`, () =>
      Effect.gen(function* () {
        expect(yield* threshold(() => Response.json(body))).toBeUndefined();
        expect(yield* threshold(() => Response.json({ requireCliVersionAbove: "1.0.0" }))).toBe(
          "1.0.0",
        );
      }),
    );
  }

  it.effect("not a page of a proxy", () =>
    Effect.gen(function* () {
      expect(yield* threshold(() => new Response("<html></html>"))).toBeUndefined();
    }),
  );
});
