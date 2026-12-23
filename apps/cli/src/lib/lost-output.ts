import type process from "node:process";

/** The parts of `process` this needs, so a test can pass its own. */
interface OutputProcess {
  readonly stdout: OutputStream;
  readonly stderr: OutputStream & { readonly write: (text: string) => unknown };
  exitCode?: typeof process.exitCode;
}

interface OutputStream {
  readonly on: (event: "error", listener: (error: NodeJS.ErrnoException) => void) => unknown;
}

/**
 * Fail the run when stdout cannot take the output, as with `> file` on a full
 * disk: the console drops write errors, so a script would go on with an empty file.
 * A reader that has gone (`| head`) is no failure.
 */
export const failOnLostOutput = (host: OutputProcess): void => {
  // With `> file 2>&1` the message below fails as well. Unheard, that error would end the
  // process at once, before it has deleted its signing files.
  host.stderr.on("error", () => undefined);
  let reported = false;
  host.stdout.on("error", (error) => {
    // Every later write fails too.
    if (error.code === "EPIPE" || reported) {
      return;
    }
    reported = true;
    host.stderr.write(`Could not write the output: ${error.message}\n`);
    // Only when nothing else failed. The teardown leaves an exit with 0 to this code.
    host.exitCode ||= 1;
  });
};
