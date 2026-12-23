import { Console, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import type { IdentityFile } from "@better-update/credentials-crypto";

import { makeOutputModeLayer } from "../../src/lib/output-mode";
import { quietServices } from "../../src/lib/test-fake-tools";
import { ApiClientService } from "../../src/services/api-client";
import { AuthStore } from "../../src/services/auth-store";
import { CliRuntime } from "../../src/services/cli-runtime";
import { ConfigStore } from "../../src/services/config-store";
import { IdentityStore } from "../../src/services/identity-store";

import type { ApiClient } from "../../src/services/api-client";

const collect = (target: string[]) => (line?: unknown) => {
  target.push(String(line));
};

interface Envelope {
  readonly ok: boolean;
  readonly data?: any;
  readonly error?: { readonly tag: string; readonly message: string };
}

/** A device identity that nothing in a test opens. */
export const DEVICE_FILE: IdentityFile = {
  version: 1,
  publicKey: "age1exampledevicerecipient",
  fingerprint: "SHA256:example",
  kdf: "argon2id",
  kdfParams: { time: 3, memory: 65_536, parallelism: 1 },
  salt: "c2FsdA==",
  cipher: "xchacha20poly1305",
  ct: "Y2lwaGVydGV4dA==",
};

/**
 * Run a command the way the binary does, on a machine that cannot prompt, and
 * return its exit code and what it printed.
 */
export const runCommandForTest = <Services = never>(
  command: Command.Command.Any,
  args: readonly string[],
  options: {
    readonly api: Effect.Effect<ApiClient, unknown>;
    readonly identity?: IdentityFile | undefined;
    readonly env?: Readonly<Record<string, string>>;
    readonly cwd?: string;
    readonly json?: boolean;
    readonly layer?: Layer.Layer<Services>;
  },
) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCodes: number[] = [];
    const saved: IdentityFile[] = [];
    const terminal: Console.Console = {
      ...globalThis.console,
      log: collect(stdout),
      error: collect(stderr),
      warn: collect(stderr),
    };
    const json = options.json ?? true;
    const services = Layer.mergeAll(
      quietServices,
      FetchHttpClient.layer,
      makeOutputModeLayer(json),
      Layer.succeed(CliRuntime, {
        argv: [],
        platform: "linux",
        cwd: Effect.succeed(options.cwd ?? "/"),
        getEnv: (name: string) => Effect.succeed(options.env?.[name]),
        homeDirectory: Effect.succeed("/"),
        userName: Effect.succeed("example"),
        commandEnvironment: () => Effect.succeed({}),
        setExitCode: (code) => Effect.sync(() => exitCodes.push(code)),
      }),
      Layer.succeed(IdentityStore, {
        load: Effect.sync(() => (options.identity === undefined ? null : options.identity)),
        save: (file) => Effect.sync(() => saved.push(file)),
        clear: Effect.void,
      }),
      Layer.succeed(ApiClientService, {
        get: options.api,
      } as unknown as typeof ApiClientService.Service),
      Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
      Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
    );
    const layer = options.layer === undefined ? services : Layer.merge(services, options.layer);
    const run = Command.runWith(command, { version: "0.0.0" });
    yield* (run(args) as Effect.Effect<void, never, Layer.Success<typeof layer>>).pipe(
      Effect.provide(layer),
      Effect.provideService(Console.Console, terminal),
    );
    return {
      exitCode: exitCodes.at(-1) ?? 0,
      stdout,
      stderr,
      savedIdentities: saved,
      envelopes: json ? stdout.map((line): Envelope => JSON.parse(line)) : [],
    };
  });
