import { execFileSync } from "node:child_process";
import path from "node:path";

const CLI_ROOT = path.resolve(import.meta.dirname, "../..");

interface Run {
  readonly code: number;
  readonly lines: number;
  readonly last: string | undefined;
  readonly elapsedMs: number;
}

/** Runs in a Bun process of its own: the pty is Bun's, and vitest runs on Node. */
const runInBun = (
  command: string,
  args: readonly string[],
  times: number,
  env: NodeJS.ProcessEnv = process.env,
): { readonly runs: readonly Run[]; readonly lingeredMs: number } => {
  const script = `import { Effect } from "effect";
    import { makeOutputModeLayer } from "${CLI_ROOT}/src/lib/output-mode.ts";
    import { runInPty } from "${CLI_ROOT}/src/lib/pty-runner.ts";
    const { command, args, times, env } = JSON.parse(process.env.INPUT);
    const runs = [];
    for (let run = 0; run < times; run += 1) {
      const lines = [];
      const started = performance.now();
      const code = await Effect.runPromise(
        runInPty({
          command,
          args,
          cwd: process.cwd(),
          env,
          silent: true,
          onLine: (line) => {
            lines.push(line);
          },
        }).pipe(Effect.provide(makeOutputModeLayer(false))),
      );
      const elapsedMs = performance.now() - started;
      runs.push({ code, lines: lines.length, last: lines.at(-1), elapsedMs });
    }
    const ended = performance.now();
    process.on("exit", () => {
      console.log(JSON.stringify({ runs, lingeredMs: performance.now() - ended }));
    });`;
  const stdout = execFileSync("bun", ["-e", script], {
    cwd: CLI_ROOT,
    encoding: "utf8",
    env: { ...process.env, INPUT: JSON.stringify({ command, args, times, env }) },
    stdio: ["ignore", "pipe", "ignore"],
  });
  return JSON.parse(stdout) as ReturnType<typeof runInBun>;
};

describe("runInPty", () => {
  it("ends with the command, with all of its output delivered", () => {
    const { runs, lingeredMs } = runInBun("sh", ["-c", "seq 1 20000; exit 3"], 5);
    expect(runs.map(({ code, lines, last }) => ({ code, lines, last }))).toStrictEqual(
      Array.from({ length: 5 }, () => ({ code: 3, lines: 20_000, last: "20000" })),
    );
    // A run that misses the end of the output waits out a grace of 1000 ms. The
    // fastest run counts, so that a busy machine cannot fail this.
    expect(Math.min(...runs.map((run) => run.elapsedMs))).toBeLessThan(900);
    // Nor may that grace keep the process alive once the output is in.
    expect(lingeredMs).toBeLessThan(500);
  }, 30_000);

  it("gives the command the environment it is told, and no more", () => {
    const seen = `printf "%s\\n" "\${INPUT-unset} $GIVEN"`;
    const env = { PATH: process.env["PATH"], GIVEN: "given" };
    expect(runInBun("sh", ["-c", seen], 1, env).runs).toMatchObject([
      { code: 0, last: expect.stringContaining("unset given") },
    ]);
  }, 30_000);

  it("reports a command that cannot be started as exit code 1", () => {
    expect(runInBun("/nonexistent/tool", [], 1).runs).toMatchObject([{ code: 1, lines: 0 }]);
  }, 30_000);
});
