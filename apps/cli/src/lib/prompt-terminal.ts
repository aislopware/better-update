import process from "node:process";

import { Effect, Layer, Stdio, Stream, Terminal } from "effect";

const promptTerminal = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal;
  const stdio = yield* Stdio.Stdio;
  if (yield* stdio.stdoutIsTerminal) {
    return terminal;
  }
  return Terminal.make({
    ...terminal,
    display: (text) => Effect.uninterruptible(Stream.make(text).pipe(Stream.run(stdio.stderr()))),
    // A prompt erases wrapped lines by these, and a redirected stdout has none.
    columns: Effect.sync(() => (process.stderr.isTTY ? process.stderr.columns : 0)),
    rows: Effect.sync(() => (process.stderr.isTTY ? process.stderr.rows : 0)),
  });
});

/**
 * The terminal, but one that draws prompts on stderr when stdout is not a terminal.
 * `eval "$(better-update env pull --stdout)"` would otherwise hang on a question nobody
 * sees, and the shell would run its text.
 */
export const PromptTerminalLive = Layer.effect(Terminal.Terminal, promptTerminal);
