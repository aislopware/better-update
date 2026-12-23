import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { ChildProcess } from "effect/process";

import { runExitCode, runTextOrFail, signalExitCode } from "./child-process";
import { runTool } from "./exec-tool";

const runShell = (script: string) => runExitCode(ChildProcess.make("sh", ["-c", script]));

describe(signalExitCode, () => {
  it("returns 1 for a signal this platform does not know", () => {
    expect(signalExitCode("SIGNOTREAL")).toBe(1);
  });
});

describe(runExitCode, () => {
  it.effect("returns the child's exit code", () =>
    Effect.gen(function* () {
      expect(yield* runShell("exit 3")).toBe(3);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("returns 128+n for a child killed by a signal", () =>
    Effect.gen(function* () {
      expect(yield* runShell("kill -TERM $$")).toBe(143);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fails with PlatformError when the binary is missing", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(runExitCode(ChildProcess.make("bu-no-such-binary", [])));
      expect(error._tag).toBe("PlatformError");
      expect(error.reason._tag).toBe("NotFound");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  // A pipe holds about 64 KiB; without a reader the child blocks on the next write.
  it.effect("drains a piped stdout larger than the pipe buffer", () =>
    Effect.gen(function* () {
      expect(yield* runShell("head -c 1048576 /dev/zero")).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe(runTextOrFail, () => {
  const run = (script: string) => runTextOrFail(ChildProcess.make("sh", ["-c", script]));

  it.effect("returns the stdout of a command that succeeds", () =>
    Effect.gen(function* () {
      expect(yield* run("echo out; echo note >&2")).toBe("out\n");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fails with the exit code and what the command said about it", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(run("echo '{}'; echo 'no such module' >&2; exit 3"));
      expect(error).toMatchObject({
        _tag: "CommandExitError",
        exitCode: 3,
        message: "exit code 3: no such module",
      });
      expect(yield* Effect.flip(run("echo said on stdout; exit 1"))).toMatchObject({
        message: "exit code 1: said on stdout",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

// In a process of its own: which of the CLI's two streams the child writes to is
// only visible from outside.
describe("runStreaming", () => {
  const cliRoot = path.resolve(import.meta.dirname, "../..");
  const printFromChild = (json: boolean) =>
    runTool("bun", [
      "-e",
      `import { BunServices } from "@effect/platform-bun";
       import { Effect } from "effect";
       import { runStreaming } from "${cliRoot}/src/lib/child-process.ts";
       import { makeOutputModeLayer } from "${cliRoot}/src/lib/output-mode.ts";
       const code = await Effect.runPromise(
         runStreaming("sh", ["-c", "echo $NAME; pwd; head -c 200000 /dev/zero | tr '\\\\0' x; echo end; exit 3"], {
           cwd: "/", env: { NAME: "child-line" }, extendEnv: true,
         }).pipe(Effect.provide(BunServices.layer), Effect.provide(makeOutputModeLayer(${String(json)}))),
       );
       console.log("exit=" + code);`,
    ]);

  it.effect("keeps the child's stdout off ours in --json mode, and loses none of it", () =>
    Effect.gen(function* () {
      const result = yield* printFromChild(true);
      expect(result.stdout).toBe("exit=3\n");
      expect(result.stderr).toBe(`child-line\n/\n${"x".repeat(200_000)}end\n`);
    }),
  );

  it.effect("lets the child write to our stdout in human mode", () =>
    Effect.gen(function* () {
      const result = yield* printFromChild(false);
      expect(result.stdout).toContain("child-line\n/\n");
      expect(result.stdout).toContain("end\nexit=3\n");
      expect(result.stderr).toBe("");
    }),
  );
});
