import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { makeInteractiveModeLayer } from "../../lib/interactive-mode";
import { makeOutputModeLayer } from "../../lib/output-mode";
import { ApiClientService } from "../../services/api-client";
import { AuthStore } from "../../services/auth-store";
import { CliRuntime } from "../../services/cli-runtime";
import { ConfigStore } from "../../services/config-store";
import { insightsCommand } from "../channels/insights";
import { analyticsCommand } from "./index";

import type { ApiClient } from "../../services/api-client";

const UPDATE_ID = "11111111-2222-4333-8444-555555555555";
const BREAKDOWN = { manifest: 3, directive: 1, no_update: 6 };
const TOTALS = { totalRequests: 10, uniqueDevices: 4 };

/** The analytics answers of a server whose Analytics Engine is up or down. */
const stubApi = (unavailable: boolean) =>
  ({
    analytics: {
      adoption: () =>
        Effect.succeed({
          updates: unavailable
            ? []
            : [
                {
                  updateId: UPDATE_ID,
                  devices: 4,
                  firstSeen: "2026-03-25T10:00:00Z",
                  lastSeen: "2026-03-29T18:00:00Z",
                },
              ],
          unavailable,
        }),
      platforms: () =>
        Effect.succeed({
          platforms: unavailable ? [] : [{ platform: "ios", requests: 10, devices: 4 }],
          unavailable,
        }),
      updates: () =>
        Effect.succeed({
          updateId: UPDATE_ID,
          ...TOTALS,
          byResponseType: BREAKDOWN,
          timeSeries: [],
          unavailable,
        }),
      channels: () =>
        Effect.succeed({
          channel: "main",
          ...TOTALS,
          responseTypeDistribution: BREAKDOWN,
          unavailable,
        }),
      downloads: () =>
        Effect.succeed({
          downloads: 5,
          patchDownloads: 3,
          fullDownloads: 2,
          notFound: 1,
          bytesServed: 900,
          patchEligibleRequests: 4,
          unavailable,
        }),
    },
  }) as unknown as ApiClient;

const runAnalytics = Command.runWith(analyticsCommand, { version: "0.0.0" });
const runInsights = Command.runWith(insightsCommand, { version: "0.0.0" });

/** Everything the command writes to stdout, line by line. */
const stdoutOf = <Req>(
  run: Effect.Effect<void, unknown, Req>,
  options: { readonly json: boolean; readonly unavailable: boolean },
) =>
  Effect.gen(function* () {
    const services = Layer.mergeAll(
      NodeServices.layer,
      FetchHttpClient.layer,
      makeInteractiveModeLayer(false),
      makeOutputModeLayer(options.json),
      Layer.succeed(CliRuntime, {
        cwd: Effect.succeed("/project"),
        getEnv: (name: string) =>
          Effect.succeed(name === "BETTER_UPDATE_PROJECT_ID" ? "project-1" : undefined),
      } as unknown as typeof CliRuntime.Service),
      Layer.succeed(ApiClientService, {
        get: Effect.succeed(stubApi(options.unavailable)),
      } as unknown as typeof ApiClientService.Service),
      Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
      Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
    );
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((value: unknown) => {
      lines.push(String(value));
    });
    yield* (run as Effect.Effect<void, unknown, Layer.Success<typeof services>>).pipe(
      Effect.provide(services),
      Effect.ensuring(
        Effect.sync(() => {
          spy.mockRestore();
        }),
      ),
    );
    return lines;
  });

const TRAFFIC = {
  "Total Requests": "10",
  "Unique Devices": "4",
  Manifest: "3",
  Directive: "1",
  "No Update": "6",
};

const metricCommands = [
  {
    name: "analytics updates",
    run: runAnalytics(["updates", "--update-id", UPDATE_ID]),
    data: { "Update ID": UPDATE_ID, ...TRAFFIC },
  },
  {
    name: "analytics channels",
    run: runAnalytics(["channels", "--channel", "main"]),
    data: { Channel: "main", ...TRAFFIC },
  },
  {
    name: "channels insights",
    run: runInsights(["main"]),
    data: { Channel: "main", ...TRAFFIC },
  },
  {
    name: "analytics downloads",
    run: runAnalytics(["downloads"]),
    data: {
      Downloads: "5",
      Patch: "3",
      "Full Bundle": "2",
      "Not Found": "1",
      "Bytes Served": "900",
      "Patch Rate": "75%",
    },
  },
];

const tableCommands = [
  {
    name: "analytics adoption",
    run: runAnalytics(["adoption"]),
    items: [
      {
        "Update ID": UPDATE_ID,
        Devices: "4",
        "First Seen": "2026-03-25T10:00:00Z",
        "Last Seen": "2026-03-29T18:00:00Z",
      },
    ],
  },
  {
    name: "analytics platforms",
    run: runAnalytics(["platforms"]),
    items: [{ Platform: "ios", Requests: "10", Devices: "4" }],
  },
];

const dataOf = (lines: readonly string[]): unknown => {
  // One document per command: a second line would break a script's JSON.parse.
  expect(lines).toHaveLength(1);
  return (JSON.parse(lines[0] ?? "") as { readonly data: unknown }).data;
};

describe("analytics --json", () => {
  it.live.each(metricCommands)("$name keeps its keys and adds unavailable", ({ run, data }) =>
    Effect.gen(function* () {
      const up = yield* stdoutOf(run, { json: true, unavailable: false });
      const down = yield* stdoutOf(run, { json: true, unavailable: true });

      expect(dataOf(up)).toStrictEqual({ ...data, unavailable: false });
      expect(dataOf(down)).toStrictEqual({ ...data, unavailable: true });
    }),
  );

  it.live.each(tableCommands)("$name keeps its items and adds unavailable", ({ run, items }) =>
    Effect.gen(function* () {
      const up = yield* stdoutOf(run, { json: true, unavailable: false });
      const down = yield* stdoutOf(run, { json: true, unavailable: true });

      expect(dataOf(up)).toStrictEqual({ items, unavailable: false });
      expect(dataOf(down)).toStrictEqual({ items: [], unavailable: true });
    }),
  );
});

describe("analytics for a person", () => {
  it.live.each([...metricCommands, ...tableCommands])(
    "$name says when it could not ask",
    ({ run }) =>
      Effect.gen(function* () {
        const up = yield* stdoutOf(run, { json: false, unavailable: false });
        const down = yield* stdoutOf(run, { json: false, unavailable: true });

        expect(up.join("\n")).not.toContain("Analytics unavailable");
        expect(up.length).toBeGreaterThan(1);
        expect(down.join("\n")).toContain("Analytics unavailable");
      }),
  );
});
