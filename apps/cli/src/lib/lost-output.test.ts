import { PassThrough } from "node:stream";

import { failOnLostOutput } from "./lost-output";

const host = (exitCode?: number) => {
  const reported: string[] = [];
  const stderr = new PassThrough();
  stderr.setEncoding("utf8").on("data", (text: string) => reported.push(text));
  return {
    stdout: new PassThrough(),
    stderr,
    exitCode,
    reported,
  };
};

const failure = (code: string) => Object.assign(new Error(`${code}: example`), { code });

describe(failOnLostOutput, () => {
  it("reports a full disk once and fails the run", () => {
    const target = host();
    failOnLostOutput(target);
    target.stdout.emit("error", failure("ENOSPC"));
    target.stdout.emit("error", failure("ENOSPC"));
    expect(target.exitCode).toBe(1);
    expect(target.reported).toStrictEqual(["Could not write the output: ENOSPC: example\n"]);
  });

  it("goes on when stderr cannot take the message either (`> file 2>&1`)", () => {
    const target = host();
    failOnLostOutput(target);
    target.stdout.emit("error", failure("ENOSPC"));
    expect(() => target.stderr.emit("error", failure("ENOSPC"))).not.toThrow();
    expect(target.exitCode).toBe(1);
  });

  it("keeps the code of a command that has failed already", () => {
    const target = host(5);
    failOnLostOutput(target);
    target.stdout.emit("error", failure("ENOSPC"));
    expect(target.exitCode).toBe(5);
  });

  it("takes a reader that has gone for no failure", () => {
    const target = host();
    failOnLostOutput(target);
    target.stdout.emit("error", failure("EPIPE"));
    expect(target.exitCode).toBeUndefined();
    expect(target.reported).toStrictEqual([]);
  });
});
