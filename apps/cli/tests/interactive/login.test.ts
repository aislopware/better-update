import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";

import { ptyCliEnv, spawnPty } from "../helpers/pty-driver";

const CLI_BINARY = path.resolve(import.meta.dirname, "../../dist/better-update");

const ACCEPTED_TOKEN = "cli_session_example";

describe("login --api-key (interactive PoC)", () => {
  let homeDir: string;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    homeDir = mkdtempSync(path.join(os.tmpdir(), "better-update-pty-home-"));
    server = createServer((request, response) => {
      const accepted = request.headers.authorization === `Bearer ${ACCEPTED_TOKEN}`;
      response.statusCode = request.url === "/api/me" && accepted ? 200 : 401;
      response.setHeader("content-type", "application/json");
      response.end("{}");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("the test server has no port");
    }
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
  });

  afterEach(() => {
    server.closeAllConnections();
    server.close();
    rmSync(homeDir, { recursive: true, force: true });
  });

  const pasteToken = async (token: string) => {
    const driver = spawnPty(CLI_BINARY, ["login", "--api-key"], {
      env: { ...ptyCliEnv(homeDir), BETTER_UPDATE_URL: baseUrl },
    });
    await driver.expect(/Paste your session token/, { timeoutMs: 15_000 });
    driver.send(token);
    driver.enter();
    return driver;
  };

  const authFile = () => path.join(homeDir, ".better-update/auth.json");

  it("prompts for a token and stores one that the server accepts", async () => {
    const driver = await pasteToken(ACCEPTED_TOKEN);
    await driver.expect("Logged in successfully", { timeoutMs: 10_000 });
    const code = await driver.waitExit({ timeoutMs: 5000 });
    expect(code).toBe(0);

    const authJson = JSON.parse(readFileSync(authFile(), "utf8")) as { token: string };
    expect(authJson.token).toBe(ACCEPTED_TOKEN);
  });

  it("asks on the terminal, not in the output, when stdout is redirected", async () => {
    const driver = spawnPty(
      "sh",
      ["-c", '"$0" login --api-key > "$1"', CLI_BINARY, path.join(homeDir, "out")],
      { env: { ...ptyCliEnv(homeDir), BETTER_UPDATE_URL: baseUrl } },
    );
    await driver.expect(/Paste your session token/, { timeoutMs: 15_000 });
    driver.send(ACCEPTED_TOKEN);
    driver.enter();
    await expect(driver.waitExit()).resolves.toBe(0);
    const output = readFileSync(path.join(homeDir, "out"), "utf8");
    expect(output).toContain("Logged in successfully");
    expect(output).not.toContain("Paste your session token:");
    expect(output).not.toContain("\u001B");
  });

  it("does not store a token that the server refuses", async () => {
    const driver = await pasteToken("browser_session_example");
    await driver.expect("was not saved", { timeoutMs: 10_000 });
    const code = await driver.waitExit({ timeoutMs: 5000 });
    expect(code).toBe(3);
    expect(existsSync(authFile())).toBe(false);
  });
});
