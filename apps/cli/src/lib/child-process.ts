import os from "node:os";
import process from "node:process";

import { Data, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { PlatformError } from "effect/PlatformError";

import { OutputMode } from "./output-mode";

/**
 * How this CLI runs an external process.
 *
 * Effect v4 moved the run-and-collect conveniences off the `Command` value and
 * onto the `ChildProcessSpawner` service, so every call site would otherwise
 * have to pull the service out of context first. These wrappers keep the
 * `.pipe` chains at the call sites intact.
 */

/**
 * Run a command and return everything it wrote to stdout.
 *
 * As in v3, the exit code is NOT checked: callers here read tools that report
 * "nothing found" via a non-zero exit with usable stdout (`git symbolic-ref` on
 * a detached HEAD, `keytool` on a bad password) and decide for themselves what
 * an empty result means.
 */
export const runText = (
  command: ChildProcess.Command,
): Effect.Effect<string, PlatformError, ChildProcessSpawner.ChildProcessSpawner> =>
  ChildProcessSpawner.ChildProcessSpawner.pipe(
    Effect.flatMap((spawner) => spawner.string(command)),
  );

/** A command that ran and exited non-zero; the message holds what it printed. */
export class CommandExitError extends Data.TaggedError("CommandExitError")<{
  readonly exitCode: number;
  readonly message: string;
}> {}

/**
 * Like {@link runText}, for a tool whose output only counts when it succeeded:
 * a non-zero exit fails with what the tool wrote to stderr.
 */
export const runTextOrFail = (
  command: ChildProcess.Command,
): Effect.Effect<
  string,
  PlatformError | CommandExitError,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* spawner.spawn(command);
      const [stdout, stderr, status] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitStatus,
        ],
        { concurrency: "unbounded" },
      );
      const exitCode = shellExitCode(status);
      if (exitCode === 0) {
        return stdout;
      }
      return yield* new CommandExitError({
        exitCode,
        message: [`exit code ${String(exitCode)}`, stderr.trim() || stdout.trim()]
          .filter((part) => part.length > 0)
          .join(": "),
      });
    }),
  );

// Typed by plain name: a signal reported at runtime may not exist in this platform's table.
const signalNumbers: Readonly<Record<string, number | undefined>> = os.constants.signals;

/** The code a shell reports for a signal-killed process: 128+n, or 1 for an unknown signal. */
export const signalExitCode = (signal: string): number => {
  const number = signalNumbers[signal];
  return number === undefined ? 1 : 128 + number;
};

const shellExitCode = (status: ChildProcessSpawner.ExitStatus): ChildProcessSpawner.ExitCode =>
  status._tag === "Exited"
    ? status.code
    : ChildProcessSpawner.ExitCode(signalExitCode(status.signal));

/**
 * Run a command to completion and return its exit code. A child killed by a signal
 * returns {@link signalExitCode}; only a failure to run it fails the effect.
 */
export const runExitCode = (
  command: ChildProcess.Command,
): Effect.Effect<
  ChildProcessSpawner.ExitCode,
  PlatformError,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* spawner.spawn(command);
      // Drain piped output while waiting: a full pipe blocks the child forever.
      const status = yield* Effect.raceFirst(
        handle.exitStatus,
        Effect.andThen(Stream.runDrain(handle.all), Effect.never),
      );
      return shellExitCode(status);
    }),
  );

/** Handle `signal` in place of `runMain`, which would interrupt us, until the scope closes. */
const takeOverSignal = (signal: "SIGINT" | "SIGTERM", handler: () => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const replaced = process.listeners(signal);
      process.on(signal, handler);
      for (const listener of replaced) {
        process.off(signal, listener);
      }
      return replaced;
    }),
    (replaced) =>
      Effect.sync(() => {
        for (const listener of replaced) {
          process.on(signal, listener);
        }
        process.off(signal, handler);
      }),
  );

const forwardSignal = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal);
  } catch {
    // It exited in the meantime, which is what the signal asked for.
  }
};

/**
 * Hand the user's terminal to a command that inherits all three streams, wait for it,
 * and return its exit code as {@link runExitCode} does.
 *
 * Make the command with `detached: false`: in a session of its own it could not open
 * `/dev/tty` (ssh, sudo) or be stopped with Ctrl-Z. Sharing the terminal, it gets
 * Ctrl-C directly, so we only wait: it may finish its work, or not quit at all (a REPL).
 * SIGTERM reaches us alone and is passed on. Without a terminal SIGINT may be ours alone
 * too, and then ends the command as an interruption.
 */
export const runInTerminal = (
  command: ChildProcess.Command,
): Effect.Effect<
  ChildProcessSpawner.ExitCode,
  PlatformError,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* spawner.spawn(command);
      yield* takeOverSignal("SIGTERM", () => {
        forwardSignal(handle.pid, "SIGTERM");
      });
      if ([process.stdin, process.stdout, process.stderr].some((stream) => stream.isTTY)) {
        yield* takeOverSignal("SIGINT", () => undefined);
      }
      return shellExitCode(yield* handle.exitStatus);
    }),
  );

const STDERR_FD = 2;

/**
 * Run a command whose output goes to the user, and return its exit code. In JSON
 * mode the child writes its stdout to our stderr: the envelope is the whole stdout
 * payload.
 */
export const runStreaming = (
  command: string,
  args: readonly string[],
  options: Pick<ChildProcess.CommandOptions, "cwd" | "env" | "extendEnv"> = {},
): Effect.Effect<
  ChildProcessSpawner.ExitCode,
  PlatformError,
  ChildProcessSpawner.ChildProcessSpawner | OutputMode
> =>
  Effect.gen(function* () {
    const mode = yield* OutputMode;
    return yield* runExitCode(
      ChildProcess.make(command, args, {
        ...options,
        stdout: mode.json ? STDERR_FD : "inherit",
        stderr: "inherit",
      }),
    );
  });
