import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { spawnPty } from "../helpers/pty-driver";

const HARNESS = path.resolve(import.meta.dirname, "harness/hangup-cleanup.ts");

describe("closed terminal (PTY)", () => {
  it("runs the finalizers that delete signing files on SIGHUP", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "better-update-pty-hangup-"));
    const secretPath = path.join(dir, "secret");
    const driver = spawnPty("bun", [HARNESS, secretPath]);
    await driver.expect("building", { timeoutMs: 15_000 });
    expect(existsSync(secretPath)).toBe(true);

    // node-pty's kill() sends SIGHUP, as closing the terminal does.
    driver.kill();

    await driver.waitExit({ timeoutMs: 10_000 });
    expect(existsSync(secretPath)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});
