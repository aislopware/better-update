import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";

import { ptyCliEnv, spawnPty } from "../helpers/pty-driver";

const CLI_BINARY = path.resolve(import.meta.dirname, "../../dist/better-update");

describe("env exec (PTY)", () => {
  let homeDir: string;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    // Knows no project: the command runs without variables, which is enough here.
    server = createServer((_request, response) => {
      response.statusCode = 404;
      response.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("the test server has no port");
    }
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
    homeDir = mkdtempSync(path.join(os.tmpdir(), "better-update-pty-exec-"));
    mkdirSync(path.join(homeDir, ".better-update"));
    writeFileSync(
      path.join(homeDir, ".better-update/auth.json"),
      JSON.stringify({ token: "example" }),
    );
  });

  afterEach(() => {
    server.closeAllConnections();
    server.close();
    rmSync(homeDir, { recursive: true, force: true });
  });

  const exec = (script: string) =>
    spawnPty(
      CLI_BINARY,
      ["--non-interactive", "env", "exec", "production", "--", "sh", "-c", script],
      {
        cwd: homeDir,
        env: {
          ...ptyCliEnv(homeDir),
          BETTER_UPDATE_URL: baseUrl,
          BETTER_UPDATE_PROJECT_ID: "project-1",
        },
      },
    );

  it("leaves the command its controlling terminal", async () => {
    const driver = exec("echo asked >/dev/tty; read -r answer </dev/tty; echo got-$answer");
    await driver.expect("asked", { timeoutMs: 15_000 });
    driver.send("yes\r");
    await driver.expect("got-yes");
    await expect(driver.waitExit()).resolves.toBe(0);
  });

  it("lets the command finish what it does on Ctrl-C, and exits with its code", async () => {
    const driver = exec(
      `trap 'sleep 0.5; echo cleaned; exit 7' INT; trap 'echo cut; exit 9' TERM; echo ready; while :; do sleep 0.1; done`,
    );
    await driver.expect("ready", { timeoutMs: 15_000 });
    driver.send("\u0003");
    await driver.expect("cleaned");
    await expect(driver.waitExit()).resolves.toBe(7);
    expect(driver.stripped()).not.toContain("cut");
  });

  it("passes SIGTERM on to the command", async () => {
    const driver = exec(
      `trap 'echo stopping; exit 5' TERM; echo ready; kill -TERM $PPID; while :; do sleep 0.1; done`,
    );
    await driver.expect("stopping", { timeoutMs: 15_000 });
    await expect(driver.waitExit()).resolves.toBe(5);
  });
});
