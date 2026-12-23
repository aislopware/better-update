/** The parts of `process` this needs, so a test can pass its own. */
interface ExitingProcess {
  readonly on: (
    event: "exit" | "uncaughtException" | "unhandledRejection",
    listener: (cause: unknown) => void,
  ) => unknown;
  readonly exit: (code: number) => unknown;
  exitCode?: number | string | null | undefined;
}

export const EARLY_EXIT_MESSAGE =
  "The command was cut short: something it ran in this process, most likely the project's app.config.js, exited or threw an error outside the command. Anything it printed is on stderr.";

/**
 * Report a process that ends while its command still runs. The project's
 * `app.config.js` and its plugins run in this process: a `process.exit(0)` there would
 * pass for success, and an error thrown later from a timer would leave a script without
 * the envelope it waits for. Always exits 1, as the documented codes mean something else.
 *
 * Returns what to call once the command is done. After that an error thrown outside it
 * is only printed: it must not change the exit code that the envelope has named.
 */
export const reportEarlyExit = (
  host: ExitingProcess,
  output: {
    /** Tell that the command was cut short. Has to write synchronously. */
    readonly report: () => void;
    readonly printError: (cause: unknown) => void;
  },
): (() => void) => {
  let done = false;
  host.on("exit", () => {
    if (!done) {
      host.exitCode = 1;
      output.report();
    }
  });
  const onError = (cause: unknown) => {
    output.printError(cause);
    if (!done) {
      host.exit(1);
    }
  };
  host.on("uncaughtException", onError);
  host.on("unhandledRejection", onError);
  return () => {
    done = true;
  };
};
