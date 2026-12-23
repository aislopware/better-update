import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { TestConsole } from "effect/testing";

import { makeOutputModeLayer } from "../../lib/output-mode";
import { makeTestVault, testCommandServices } from "../../lib/test-vault";
import { AuthStore } from "../../services/auth-store";
import { ConfigStore } from "../../services/config-store";
import { envCommand } from "./index";

import type { ApiClient } from "../../services/api-client";

/**
 * Runs `env <args> --json` in a project with a `.env.local` of `dotenv` and an eas.json
 * profile that defines `API_HOST`.
 */
const run = (args: readonly string[], dotenv = "") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const projectRoot = yield* fs.makeTempDirectoryScoped();
    const file = path.join(projectRoot, ".env.local");
    yield* fs.writeFileString(file, dotenv);
    yield* fs.writeFileString(
      path.join(projectRoot, "eas.json"),
      JSON.stringify({
        projectId: "project-1",
        build: { production: { env: { API_HOST: "https://example.com" } } },
      }),
    );
    const vault = yield* makeTestVault;
    const api = {
      ...vault.api,
      orgVault: {
        ...vault.api.orgVault,
        get: () =>
          Effect.succeed({ vaultVersion: 1, rotationPending: false, envVaultCutoverAt: null }),
      },
      "env-vars": {
        bulkImport: ({ payload }: { readonly payload: { readonly entries: readonly unknown[] } }) =>
          Effect.succeed({ created: payload.entries.length, updated: 0, skipped: 0 }),
        list: () =>
          Effect.succeed({
            items: [{ id: "var-1", key: "API_HOST", environment: "preview", scope: "project" }],
            hasMore: false,
          }),
        update: () => Effect.succeed({}),
        upsertDescription: () => Effect.succeed({}),
      },
    } as unknown as ApiClient;
    yield* Command.runWith(envCommand, { version: "0.0.0" })(
      args.map((arg) => (arg === ".env.local" ? file : arg)),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          testCommandServices({ projectRoot, api, privateKey: vault.privateKey }),
          makeOutputModeLayer(true),
          Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
          Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
          FetchHttpClient.layer,
        ),
      ),
    );
    return {
      stdout: (yield* TestConsole.logLines).join("\n"),
      stderr: (yield* TestConsole.errorLines).join("\n"),
    };
  });

describe("env push --json", () => {
  it.effect.each([
    ["API_HOST=other\nAPI_TOKEN=example\n", 1],
    ["API_HOST=other\n", 0],
  ] as const)(
    "%j prints one document, and names on stderr the keys it left out",
    ([dotenv, created]) =>
      Effect.gen(function* () {
        const { stdout, stderr } = yield* run(["push", ".env.local"], dotenv);
        expect(JSON.parse(stdout)).toMatchObject({
          ok: true,
          data: { created, updated: 0, skipped: 0, skippedKeys: ["API_HOST"] },
        });
        expect(stderr).toContain("Skipped 1 key(s) defined in eas.json build profiles (API_HOST)");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("env update --json", () => {
  it.effect.each([
    [
      ["--value", "example", "--visibility", "sensitive", "--label", "Host"],
      { environment: "preview", changed: ["value", "visibility", "label"] },
    ],
    // The label is shared by every environment, so none is named.
    [["--label", "Host"], { environment: null, changed: ["label"] }],
  ] as const)("%j prints one document with what changed", ([flags, data]) =>
    Effect.gen(function* () {
      const { stdout } = yield* run(["update", "API_HOST", "--environment", "preview", ...flags]);
      expect(JSON.parse(stdout)).toMatchObject({ ok: true, data: { key: "API_HOST", ...data } });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
