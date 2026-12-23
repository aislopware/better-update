import { it } from "@effect/vitest";
import { Effect } from "effect";

import { runStubbedCommand } from "../../lib/test-command";
import { republishCommand } from "./republish";

import type { ApiClient } from "../../services/api-client";

// A republish is live at once, so a command that names two sources or two
// destinations must not quietly pick one of them.

const run = (args: readonly string[]) =>
  Effect.gen(function* () {
    const payloads: unknown[] = [];
    const result = yield* runStubbedCommand(republishCommand, args, {
      api: {
        updates: {
          republish: ({ payload }: { readonly payload: unknown }) =>
            Effect.sync(() => {
              payloads.push(payload);
              return { updates: [] };
            }),
        },
      } as unknown as ApiClient,
    });
    return { ...result, payloads };
  });

const SOURCES = [
  ["--group", "g"],
  ["--update", "u"],
  ["--branch", "main"],
  ["--channel", "production"],
] as const;

describe("update republish names one source and one destination", () => {
  for (const [index, first] of SOURCES.entries()) {
    for (const second of SOURCES.slice(index + 1)) {
      it.effect(`refuses ${first[0]} with ${second[0]}`, () =>
        Effect.gen(function* () {
          const { payloads, exitCode } = yield* run([...first, ...second, "--to-channel", "live"]);
          expect(payloads).toStrictEqual([]);
          expect(exitCode).toBe(2);
        }),
      );
    }
  }

  it.effect.each([
    ["no source", ["--to-channel", "live"]],
    ["an empty source", ["--group", "", "--to-channel", "live"]],
    ["no destination", ["--group", "g"]],
    ["an empty destination", ["--group", "g", "--to-branch", ""]],
    ["two destinations", ["--group", "g", "--to-branch", "b", "--to-channel", "live"]],
  ] as const)("refuses %s", ([, args]) =>
    Effect.gen(function* () {
      const { payloads, exitCode } = yield* run(args);
      expect(payloads).toStrictEqual([]);
      expect(exitCode).toBe(2);
    }),
  );

  it.effect("sends the update and the branch it was given", () =>
    Effect.gen(function* () {
      const { payloads } = yield* run(["--update", "u", "--to-branch", "b"]);
      expect(payloads).toStrictEqual([{ sourceUpdateId: "u", destinationBranchId: "b" }]);
    }),
  );
});
