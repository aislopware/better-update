import { PassThrough } from "node:stream";

import { terminateOnHangup } from "./hangup";

const host = (options: {
  readonly platform?: NodeJS.Platform;
  readonly stdoutTty?: boolean;
  readonly stderrTty?: boolean;
}) => {
  const hangups: (() => void)[] = [];
  // A real stream: its `error` event throws when nothing listens.
  const stream = (isTTY: boolean | undefined) => Object.assign(new PassThrough(), { isTTY });
  const killed: string[] = [];
  return {
    pid: 42,
    platform: options.platform ?? "darwin",
    stdout: stream(options.stdoutTty),
    stderr: stream(options.stderrTty),
    on: (_signal: "SIGHUP", listener: () => void) => hangups.push(listener),
    kill: (pid: number, signal: string) => killed.push(`${pid} ${signal}`),
    hangups,
    killed,
  };
};

describe(terminateOnHangup, () => {
  it.each([
    [{ stdoutTty: true }, undefined],
    [{ stderrTty: true }, undefined],
    [{ stdoutTty: true }, false],
    // `build > build.log 2>&1` in an SSH session that drops.
    [{}, false],
  ])("sends itself SIGTERM on a hangup (%o, SIGHUP ignored: %s)", (options, ignored) => {
    const target = host(options);
    terminateOnHangup(target, ignored);
    target.hangups.forEach((listener) => {
      listener();
    });
    expect(target.killed).toStrictEqual(["42 SIGTERM"]);
    // Writes to the closed terminal fail with EIO from here on.
    expect(() => target.stdout.emit("error", new Error("EIO"))).not.toThrow();
    expect(() => target.stderr.emit("error", new Error("EIO"))).not.toThrow();
  });

  it.each([
    [{}, true],
    [{ stderrTty: true }, true],
    [{}, undefined],
    [{ stdoutTty: true, platform: "win32" as const }, undefined],
  ])(
    "leaves SIGHUP alone under nohup and on Windows (%o, SIGHUP ignored: %s)",
    (options, ignored) => {
      const target = host(options);
      terminateOnHangup(target, ignored);
      expect(target.hangups).toStrictEqual([]);
    },
  );
});
