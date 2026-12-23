import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { makeInteractiveModeLayer } from "../../lib/interactive-mode";
import { makeOutputModeLayer } from "../../lib/output-mode";
import { scriptedSpawner } from "../../lib/test-spawner";
import { ApiClientService } from "../../services/api-client";
import { CliRuntime } from "../../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../../services/device-unlock-memo";
import { IdentityStore } from "../../services/identity-store";
import { runGenerate } from "./generate";

const EAS_JSON = {
  projectId: "proj_example",
  build: { staging: { environment: "preview", env: { APP_VARIANT: "staging" } } },
};

/** Runs the command; returns the environments it exported and those `@expo/fingerprint` ran with. */
const generate = (args: Partial<Parameters<typeof runGenerate>[0]>) =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(path.join(tmpdir(), "fingerprint-generate-"))),
      (created) =>
        Effect.sync(() => {
          rmSync(created, { recursive: true, force: true });
        }),
    );
    writeFileSync(path.join(dir, "eas.json"), JSON.stringify(EAS_JSON));
    const exported: string[] = [];
    const hashedWith: Readonly<Record<string, string>>[] = [];
    const api = {
      "env-vars": {
        export: ({ query }: { readonly query: { readonly environment: string } }) =>
          Effect.sync(() => {
            exported.push(query.environment);
            return { items: [] };
          }),
      },
    };
    yield* runGenerate({
      platform: undefined,
      environment: undefined,
      profile: undefined,
      ...args,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(ApiClientService, {
            get: Effect.succeed(api),
          } as unknown as typeof ApiClientService.Service),
          Layer.succeed(CliRuntime, {
            cwd: Effect.succeed(dir),
            getEnv: () => Effect.sync((): string | undefined => undefined),
            commandEnvironment: (overrides = {}) => Effect.succeed(overrides),
          } as unknown as typeof CliRuntime.Service),
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            scriptedSpawner(({ env }) => {
              hashedWith.push(env);
              return { stdout: '{"hash":"h","sources":[]}' };
            }),
          ),
          makeInteractiveModeLayer(false),
          makeOutputModeLayer(true),
          DeviceUnlockMemoLive,
          Layer.succeed(IdentityStore, {
            load: Effect.sync(() => null),
            save: () => Effect.void,
            clear: Effect.void,
          }),
        ),
      ),
    );
    return { exported, hashedWith };
  });

describe(runGenerate, () => {
  it.effect.each([{ platform: undefined }, { platform: "ios" }] as const)(
    "--profile hashes with the profile's variables (platform: $platform)",
    ({ platform }) =>
      Effect.gen(function* () {
        expect(yield* generate({ platform, profile: "staging" })).toStrictEqual({
          exported: ["preview"],
          hashedWith: [{ APP_VARIANT: "staging" }],
        });
      }),
  );

  it.effect("--environment hashes with that environment's variables", () =>
    Effect.gen(function* () {
      expect((yield* generate({ environment: "development" })).exported).toStrictEqual([
        "development",
      ]);
    }),
  );

  it.effect("without the flags it hashes with the shell environment and asks no server", () =>
    Effect.gen(function* () {
      expect(yield* generate({})).toStrictEqual({ exported: [], hashedWith: [{}] });
    }),
  );
});
