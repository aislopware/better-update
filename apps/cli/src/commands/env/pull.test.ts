import path from "node:path";
import { parseEnv } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { TestConsole } from "effect/testing";

import { makeOutputModeLayer } from "../../lib/output-mode";
import { testCommandServices } from "../../lib/test-vault";
import { AuthStore } from "../../services/auth-store";
import { CliRuntime } from "../../services/cli-runtime";
import { ConfigStore } from "../../services/config-store";
import { readDotenvFile } from "./helpers";
import { pullCommand } from "./pull";

import type { ApiClient } from "../../services/api-client";

/** Pulls over an existing `.env.local`; the variables come from the eas.json profile. */
const pull = (env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const projectRoot = yield* fs.makeTempDirectoryScoped();
    const target = path.join(projectRoot, ".env.local");
    yield* fs.writeFileString(target, "OLD=1\n");
    yield* fs.chmod(target, 0o644);
    yield* fs.writeFileString(
      path.join(projectRoot, "eas.json"),
      JSON.stringify({ projectId: "project-1", build: { production: { env } } }),
    );
    const api = {
      "env-vars": { export: () => Effect.succeed({ items: [] }) },
    } as unknown as ApiClient;
    const services = testCommandServices({ projectRoot, api, privateKey: "" });
    let exitCode = 0;
    const runtime = yield* CliRuntime.pipe(Effect.provide(services));
    yield* Command.runWith(pullCommand, { version: "0.0.0" })([
      "--profile",
      "production",
      "--force",
    ]).pipe(
      Effect.provideService(CliRuntime, {
        ...runtime,
        setExitCode: (code) =>
          Effect.sync(() => {
            exitCode = code;
          }),
      }),
      Effect.provide(
        Layer.mergeAll(
          services,
          Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
          Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
          FetchHttpClient.layer,
        ),
      ),
    );
    return { target, content: yield* fs.readFileString(target), exitCode };
  });

describe("env pull", () => {
  it.effect("leaves the pulled values readable by the current user only", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { target, content } = yield* pull({ EXAMPLE_TOKEN: "example" });
      expect(content).toBe("EXAMPLE_TOKEN='example'\n");
      const { mode } = yield* fs.stat(target);
      expect((mode % 0o1000).toString(8)).toBe("600");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("writes values that both `env push` and other dotenv readers get back", () =>
    Effect.gen(function* () {
      const env = {
        APOSTROPHE: "it's\nhere",
        BOTH: `it's "quoted"`,
        JSON: String.raw`{"a":"C:\\new"}`,
        PASSWORD: "pa$$word #1",
        PEM: "-----BEGIN-----\nabc==\n-----END-----\n",
      };
      const { target, content } = yield* pull(env);
      const pushed = yield* readDotenvFile(target).pipe(Effect.provide(makeOutputModeLayer(false)));
      expect(Object.fromEntries(pushed.map(({ key, value }) => [key, value]))).toStrictEqual(env);
      // Expo parses with this and then reads `\$` as `$`.
      expect(
        Object.fromEntries(
          Object.entries(parseEnv(content)).map(([key, value]) => [
            key,
            value?.replaceAll(String.raw`\$`, "$"),
          ]),
        ),
      ).toStrictEqual(env);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("names a value that no dotenv file can hold, and keeps the old file", () =>
    Effect.gen(function* () {
      const { content, exitCode } = yield* pull({
        FINE: "1",
        MIXED: "'\"`secret",
        // dotenv would take the backslash and the closing quote together, and read on.
        TRAILING: "#secret\\",
      });
      const stderr = (yield* TestConsole.errorLines).join("\n");
      expect(content).toBe("OLD=1\n");
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain("cannot hold the value of MIXED, TRAILING:");
      expect(stderr).not.toContain("secret");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
