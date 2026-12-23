import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { CLI_BINARY, UNROUTABLE_SERVER_URL } from "./helpers/cli";

const HANGUP_HARNESS = path.resolve(
  import.meta.dirname,
  "../interactive/harness/hangup-cleanup.ts",
);

describe("output redirected to a file", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "better-update-redirected-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Run a shell script with the CLI as `$CLI` and a scratch directory as `$DIR`. */
  const shell = async (script: string) =>
    new Promise<{ readonly code: number | null; readonly stderr: string }>((resolve) => {
      const child = spawn("sh", ["-c", script], {
        cwd: dir,
        env: {
          PATH: process.env["PATH"],
          HOME: dir,
          CI: "1",
          CLI: CLI_BINARY,
          DIR: dir,
          BETTER_UPDATE_URL: UNROUTABLE_SERVER_URL,
          BETTER_UPDATE_DISABLE_UPDATE_NOTIFIER: "1",
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("close", (code) => {
        resolve({ code, stderr });
      });
    });

  // A file size limit of zero stands in for a full disk: every write to a file fails.
  it("fails when the file cannot take it", async () => {
    const result = await shell(
      `trap '' XFSZ; ulimit -f 0; exec "$CLI" autocomplete zsh > "$DIR/out"`,
    );
    expect(readFileSync(path.join(dir, "out"), "utf8")).toBe("");
    expect(result.stderr).toContain("Could not write the output: EFBIG");
    expect(result.code).toBe(1);
  });

  it("succeeds when the reader has seen enough", async () => {
    const result = await shell(
      `{ "$CLI" autocomplete zsh; echo $? > "$DIR/code"; } | head -c 10 > /dev/null`,
    );
    expect(readFileSync(path.join(dir, "code"), "utf8")).toBe("0\n");
    expect(result.stderr).toBe("");
  });

  /** Start a run that holds a secret file, hang up, and say whether the file is gone. */
  const hangUp = async (trap: string) => {
    const secret = path.join(dir, "secret");
    const child = spawn(
      "sh",
      ["-c", `${trap} exec bun "$0" "$1" > "$2" 2>&1`, HANGUP_HARNESS, secret, `${secret}.log`],
      { stdio: "ignore" },
    );
    const ended = new Promise((resolve) => {
      child.on("close", resolve);
    });
    await vi.waitFor(
      () => {
        expect(readFileSync(`${secret}.log`, "utf8")).toContain("building");
      },
      { timeout: 15_000 },
    );
    child.kill("SIGHUP");
    return { child, ended, secret };
  };

  it("deletes signing files on SIGHUP also without a terminal", async () => {
    const { ended, secret } = await hangUp("");
    await ended;
    expect(existsSync(secret)).toBe(false);
  });

  it("goes on after a SIGHUP that nohup had it ignore", async () => {
    const { child, ended, secret } = await hangUp("trap '' HUP;");
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    expect(existsSync(secret)).toBe(true);
    child.kill("SIGTERM");
    await ended;
    expect(existsSync(secret)).toBe(false);
  });
});
