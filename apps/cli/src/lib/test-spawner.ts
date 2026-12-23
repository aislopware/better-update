import { Effect, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";

const print = (text: string) => Stream.make(new TextEncoder().encode(text));

/** What a test needs to know of a spawned command. */
export interface SpawnedCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>>;
}

interface StubOutcome {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

/** A spawner that runs nothing: `respond` decides what each command prints and how it exits. */
export const scriptedSpawner = (
  respond: (command: SpawnedCommand) => StubOutcome,
): ChildProcessSpawner.ChildProcessSpawner["Service"] =>
  ChildProcessSpawner.make((command) => {
    if (command._tag !== "StandardCommand") {
      return Effect.die(new Error("scriptedSpawner runs no pipelines"));
    }
    const {
      stdout = "",
      stderr = "",
      exitCode = 0,
    } = respond({
      command: command.command,
      args: command.args.map(String),
      cwd: command.options.cwd,
      env: Object.fromEntries(
        Object.entries(command.options.env ?? {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    });
    const code = ChildProcessSpawner.ExitCode(exitCode);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(code),
        exitStatus: Effect.succeed({ _tag: "Exited", code }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: print(stdout),
        stderr: print(stderr),
        all: print(stdout + stderr),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

/** A spawner that runs nothing: every child prints `stdout` and `stderr` and exits with `exitCode`. */
export const stubSpawner = (
  stdout: string,
  options: Omit<StubOutcome, "stdout"> = {},
): ChildProcessSpawner.ChildProcessSpawner["Service"] =>
  scriptedSpawner(() => ({ stdout, ...options }));
