/** The parts of `process` this needs, so a test can pass its own. */
interface HangupProcess {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  readonly stdout: HangupStream;
  readonly stderr: HangupStream;
  readonly on: (signal: "SIGHUP", listener: () => void) => unknown;
  readonly kill: (pid: number, signal: "SIGTERM") => unknown;
}

interface HangupStream {
  readonly isTTY?: boolean | undefined;
  readonly on: (event: "error", listener: () => void) => unknown;
}

/**
 * Treat a closed terminal (SIGHUP) like Ctrl-C. `runMain` handles only SIGINT and
 * SIGTERM, so SIGHUP would kill the CLI before its finalizers delete the decrypted
 * signing files and the temporary keychain.
 *
 * Not when `ignored`: `nohup` starts the process with SIGHUP ignored, and a handler
 * would undo that. When the system does not tell (`undefined`), only with a terminal
 * attached, because `nohup` redirects both streams.
 */
export const terminateOnHangup = (host: HangupProcess, ignored: boolean | undefined): void => {
  const hasTerminal = host.stdout.isTTY === true || host.stderr.isTTY === true;
  if (host.platform === "win32" || (ignored ?? !hasTerminal)) {
    return;
  }
  host.on("SIGHUP", () => {
    // The terminal is gone: a write that fails with EIO must not stop the cleanup.
    for (const stream of [host.stdout, host.stderr]) {
      stream.on("error", () => undefined);
    }
    host.kill(host.pid, "SIGTERM");
  });
};
