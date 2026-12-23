import { reportEarlyExit } from "./early-exit";

type Listener = (cause: unknown) => void;

const start = () => {
  const listeners = new Map<string, Listener>();
  const report = vi.fn<() => void>();
  const printError = vi.fn<Listener>();
  const host: { exitCode?: number } & Parameters<typeof reportEarlyExit>[0] = {
    on: (event, listener) => listeners.set(event, listener),
    exit: (code) => {
      host.exitCode = code;
      listeners.get("exit")?.(code);
    },
  };
  const done = reportEarlyExit(host, { report, printError });
  const raise = (event: string, cause: unknown) => listeners.get(event)?.(cause);
  return { host, report, printError, done, raise };
};

describe(reportEarlyExit, () => {
  it.each([0, 3])("reports a process that exits %i before its command and fails it", (code) => {
    const { host, report } = start();
    host.exit(code);
    expect(report).toHaveBeenCalledTimes(1);
    expect(host.exitCode).toBe(1);
  });

  it.each(["uncaughtException", "unhandledRejection"])("ends a running command on %s", (event) => {
    const { host, report, printError, raise } = start();
    const late = new Error("late");
    raise(event, late);
    expect(printError).toHaveBeenCalledWith(late);
    expect(report).toHaveBeenCalledTimes(1);
    expect(host.exitCode).toBe(1);
  });

  it("keeps the result of a command that is done", () => {
    const { host, report, printError, done, raise } = start();
    done();
    host.exitCode = 5;
    raise("uncaughtException", new Error("late"));
    expect(printError).toHaveBeenCalledTimes(1);
    expect(host.exitCode).toBe(5);
    host.exit(5);
    expect(report).not.toHaveBeenCalled();
    expect(host.exitCode).toBe(5);
  });
});
