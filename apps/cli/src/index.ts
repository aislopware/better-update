// Must stay the FIRST import: `@expo/require-utils` snapshots the Node API
// this installs while `@expo/config-plugins` loads during startup, so it has
// to run before any other import is evaluated — only a bare import can.
// eslint-disable-next-line import/no-unassigned-import -- polyfill must be evaluated before every other import; a named import + call would run after them
import "./lib/strip-typescript-types-shim";

import { spawn } from "node:child_process";
import { Console as NodeConsole } from "node:console";
import { writeSync } from "node:fs";
import { inspect } from "node:util";

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Cause, Console, Effect, Layer, Logger, Runtime, Stdio } from "effect";
import { CliConfig, Command } from "effect/cli";

import type { CliError } from "effect/cli";

import pkg from "../package.json" with { type: "json" };
import { CliLive, MaintenanceLive } from "./app-layer";
import { commandRegistry } from "./command-registry";
import { CliRoot } from "./lib/cli-root";
import {
  buildKnownCommandTree,
  makeCommandNameLayer,
  resolveCommandName,
} from "./lib/command-output";
import { EARLY_EXIT_MESSAGE, reportEarlyExit } from "./lib/early-exit";
import { makeErrorEnvelope, serializeEnvelope } from "./lib/envelope";
import { CLI_BUILT_INS, detectJsonMode, GLOBAL_FLAGS } from "./lib/global-flags";
import { terminateOnHangup } from "./lib/hangup";
import { isHangupIgnored } from "./lib/hangup-ignored";
import { InteractiveMode } from "./lib/interactive-mode";
import { failOnLostOutput } from "./lib/lost-output";
import { enforceMinVersion } from "./lib/min-version-gate";
import { selfCommand } from "./lib/standalone";
import { bootstrapVersionCheck, refreshVersionCacheIfStale } from "./lib/version-notifier";
import { BSDIFF_CHILD_FLAG, endAbandonedDiff, runBsdiffChild } from "./services/bsdiff";
import { CliRuntime, CliRuntimeLive } from "./services/cli-runtime";

const REFRESH_VERSION_CACHE_FLAG = "__refresh-version-cache";

// Re-invoke ourselves for the background cache refresh.
const spawnDetachedRefresh = (): void => {
  const { command, args } = selfCommand([REFRESH_VERSION_CACHE_FLAG]);
  const child = spawn(command, [...args], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
};

// Runs before every command handler (inside the root command's context, so it
// sees the parsed global flags). Hard gate first: refuse to run when the server
// has retired this CLI version — fails open when the minimum can't be resolved.
const preflight = Effect.gen(function* () {
  yield* enforceMinVersion(pkg.version);
  const mode = yield* InteractiveMode;
  yield* bootstrapVersionCheck(pkg.version, spawnDetachedRefresh, {
    // Suppress the upgrade notice under --json / --non-interactive / CI — EAS
    // parity: it is stderr chrome a machine consumer has no use for.
    quiet: !mode.allow,
  });
});

const tree = Command.make("better-update").pipe(
  Command.withDescription("Publish OTA updates and builds for Expo apps"),
  Command.withSubcommands(commandRegistry),
);

/** What the output goes to, also when `main` has put stderr in place of `process.stdout`. */
const { stdout } = process;

// The process console: handlers always get it, so the JSON envelope lands on
// stdout even when the surrounding parse phase was redirected (see `main`).
// Backed by the `process.stdout` stream rather than `globalThis.console`: Bun's
// own console writer is not drained at exit once the Terminal layer releases
// stdin, so anything past the first pipe buffer (64 KiB — a completion script,
// a long `--json` list) was silently cut off when piped.
const stdoutConsole = new NodeConsole({ stdout, stderr: process.stderr });

// Everything to stderr: used around the parse phase in --json mode so help /
// usage rendering can never pollute the single-envelope stdout stream.
const stderrConsole = new NodeConsole({ stdout: process.stderr, stderr: process.stderr });

const root = tree.pipe(
  Command.provideEffectDiscard(preflight),
  Command.provide(CliLive),
  Command.provide(makeCommandNameLayer(tree)),
  Command.provide(
    Layer.succeed(CliRoot, { command: tree.pipe(Command.withGlobalFlags(GLOBAL_FLAGS)) }),
  ),
  Command.provide(Layer.succeed(Console.Console, stdoutConsole)),
  Command.withGlobalFlags(GLOBAL_FLAGS),
);

const setExitCode = (code: number) =>
  Effect.andThen(CliRuntime, (runtime) => runtime.setExitCode(code));

// `--help` and a bare group render help and succeed; every other CliError
// (unknown option, missing argument, invalid value, ...) is a usage error.
const isPlainHelp = (error: CliError.CliError): boolean =>
  error._tag === "ShowHelp" && error.errors.length === 0;

const usageErrorMessage = (error: CliError.CliError): string =>
  error._tag === "ShowHelp" ? error.errors.map((cause) => cause.message).join("\n") : error.message;

/** The error envelope for what ends a run outside a command handler. */
const outerErrorEnvelope = (
  args: readonly string[],
  error: { readonly code: number; readonly tag: string; readonly message: string },
): string =>
  serializeEnvelope(
    makeErrorEnvelope(resolveCommandName(args, buildKnownCommandTree(tree)), error),
  );

/**
 * Usage errors exit 2. Command.run already rendered help + the error on the
 * active console; in --json mode that console is stderr, and the machine
 * consumer additionally gets the standard error envelope on stdout.
 */
const reportUsageError = (
  error: CliError.CliError,
  args: readonly string[],
  json: boolean,
): Effect.Effect<void, never, CliRuntime> =>
  Effect.gen(function* () {
    if (isPlainHelp(error)) {
      return;
    }
    if (json) {
      stdoutConsole.log(
        outerErrorEnvelope(args, {
          code: 2,
          tag: "UsageError",
          message: usageErrorMessage(error),
        }),
      );
    }
    yield* setExitCode(2);
  });

/** Set by `main`; see {@link reportEarlyExit}. */
let commandDone = (): void => undefined;

const main = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const args = yield* stdio.args;
  const json = detectJsonMode(args);
  if (json) {
    // The project's app.config.js runs in this process, and what it (or a library)
    // prints would land on stdout next to the envelope. Bun's `console.log` does not
    // go through `process.stdout`, so both are replaced.
    Object.assign(globalThis.console, stderrConsole);
    Object.defineProperty(process, "stdout", {
      value: process.stderr,
      configurable: true,
      enumerable: true,
      writable: true,
    });
  }
  commandDone = reportEarlyExit(process, {
    report: () => {
      const message = json
        ? outerErrorEnvelope(args, { code: 1, tag: "EarlyExitError", message: EARLY_EXIT_MESSAGE })
        : EARLY_EXIT_MESSAGE;
      writeSync(json ? 1 : 2, `${message}\n`);
    },
    printError: (cause) => {
      writeSync(2, `${inspect(cause)}\n`);
    },
  });
  const run = Command.run(root, { version: pkg.version }).pipe(
    Effect.provide(CliConfig.layer({ builtIns: CLI_BUILT_INS })),
    Effect.catchTag("CliRetiredError", ({ _tag: tag, message }) => {
      if (json) {
        stdoutConsole.log(outerErrorEnvelope(args, { code: 1, tag, message }));
      }
      return setExitCode(1);
    }),
    Effect.matchEffect({
      onFailure: (error) => reportUsageError(error, args, json),
      onSuccess: () => Effect.void,
    }),
  );
  return yield* Effect.provideService(run, Console.Console, json ? stderrConsole : stdoutConsole);
});

// Let the stream buffers reach the pipe before `process.exit` — Bun does not
// flush them on a forced exit (a failed / interrupted main fiber; success
// paths set `process.exitCode` and exit naturally).
const flushStdio = async (): Promise<void> =>
  new Promise((resolve) => {
    stdout.write("", () => {
      process.stderr.write("", () => {
        resolve();
      });
    });
  });

/** The hidden first arguments are for the times this CLI starts itself. */
const programFor = (firstArgument: string | undefined) => {
  if (firstArgument === REFRESH_VERSION_CACHE_FLAG) {
    return refreshVersionCacheIfStale.pipe(Effect.provide(MaintenanceLive));
  }
  if (firstArgument === BSDIFF_CHILD_FLAG) {
    endAbandonedDiff(process);
    return runBsdiffChild(process.argv.slice(3)).pipe(
      Effect.catch((error) => Effect.andThen(Console.error(error.message), setExitCode(1))),
      Effect.provide(CliRuntimeLive),
    );
  }
  return main.pipe(Effect.provide(Layer.mergeAll(BunServices.layer, CliRuntimeLive)));
};

// stdout carries only command output, so anything logged goes to stderr. A crash
// outside a command handler is reported here rather than by `runMain`, whose own
// report runs outside this logger setting and prints on stdout.
const reported = programFor(process.argv[2]).pipe(
  Effect.tapCause((cause) =>
    Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(cause),
  ),
  Effect.provideService(Logger.LogToStderr, true),
);

terminateOnHangup(process, isHangupIgnored(process.platform));
failOnLostOutput(process);

BunRuntime.runMain(reported, {
  disableErrorReporting: true,
  teardown: (exit, onExit) => {
    commandDone();
    Runtime.defaultTeardown(exit, (code) => {
      flushStdio().then(
        () => {
          onExit(code);
        },
        () => {
          onExit(code);
        },
      );
    });
  },
});
