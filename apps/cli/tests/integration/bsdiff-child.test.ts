import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { hasBsdiff40Magic } from "@better-update/bsdiff/magic";
import { Effect } from "effect";

import { BsdiffService, BsdiffServiceLive } from "../../src/services/bsdiff";
import { CLI_BINARY, makeCliSandbox } from "./helpers/cli";

import type { CliSandbox } from "./helpers/cli";

// `update publish` starts the binary again for each diff, so that it can end one that
// takes too long. This is the only tier where the binary that does so exists.
describe("the process that computes one bsdiff patch", () => {
  let cli: CliSandbox;
  let dir = "";

  beforeAll(() => {
    cli = makeCliSandbox();
    dir = mkdtempSync(path.join(os.tmpdir(), "bsdiff-child-"));
  });

  afterAll(() => {
    cli.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes the patch and prints nothing", async () => {
    const [base, next, patch] = ["base", "new", "patch"].map((name) => path.join(dir, name));
    writeFileSync(base!, "module.exports = 1;\n".repeat(500));
    writeFileSync(next!, `${"module.exports = 1;\n".repeat(499)}module.exports = 2;\n`);
    const result = await cli.run(["__bsdiff", base!, next!, patch!]);
    expect(result).toStrictEqual({ stdout: "", stderr: "", exitCode: 0, timedOut: false });
    expect(hasBsdiff40Magic(readFileSync(patch!))).toBe(true);
  });

  // The publish swallows a failed diff, so a wrong command line would only show as "no
  // patches". Bun runs the source here: this test is not the CLI's own process.
  it("is the one that the publish starts", async () => {
    const [baseFilePath, newFilePath, outPath] = ["old", "next", "made"].map((name) =>
      path.join(dir, name),
    );
    writeFileSync(baseFilePath!, "module.exports = 1;\n");
    writeFileSync(newFilePath!, "module.exports = 2;\n");
    const { argv, execPath } = process;
    process.execPath = "bun";
    process.argv = ["bun", path.resolve(import.meta.dirname, "../../src/index.ts")];
    try {
      await BsdiffService.pipe(
        Effect.flatMap((service) =>
          service.diff({
            baseFilePath: baseFilePath!,
            newFilePath: newFilePath!,
            outPath: outPath!,
          }),
        ),
        Effect.provide(BsdiffServiceLive),
        Effect.runPromise,
      );
    } finally {
      process.execPath = execPath;
      process.argv = argv;
    }
    const patch = readFileSync(outPath!);
    expect(hasBsdiff40Magic(patch)).toBe(true);
    // The header's last field is the size of the new file.
    expect(patch.readUInt32LE(24)).toBe(20);
  });

  it("fails with the reason alone on stderr", async () => {
    const missing = path.join(dir, "missing");
    const result = await cli.run(["__bsdiff", missing, missing, path.join(dir, "out")]);
    expect(result).toMatchObject({ stdout: "", exitCode: 1, timedOut: false });
    expect(result.stderr).toMatch(/^failed to read old file .*missing: .*\n$/u);
  });

  it("ends soon after the CLI that started it was killed", async () => {
    const [base, next] = ["slow-base", "slow-new"].map((name) => path.join(dir, name));
    // A long run of one byte that a few others break: this diff takes minutes.
    const run = Buffer.alloc(1_000_000, "A");
    writeFileSync(next!, run);
    for (let at = 50_000; at < run.length; at += 123_457) {
      run.write("B", at);
    }
    writeFileSync(base!, run);
    // The shell stands in for the CLI.
    const parent = spawn(
      "sh",
      ["-c", `"$0" "$@" & echo $!; wait`, CLI_BINARY, "__bsdiff", base!, next!, `${base!}.out`],
      { env: { PATH: process.env["PATH"], HOME: dir }, stdio: ["ignore", "pipe", "ignore"] },
    );
    const child = await new Promise<number>((resolve) => {
      parent.stdout.once("data", (chunk: Buffer) => {
        resolve(Number(chunk.toString()));
      });
    });
    const isRunning = () => spawnSync("kill", ["-0", String(child)]).status === 0;
    await new Promise((resolve) => {
      setTimeout(resolve, 1500);
    });
    try {
      expect(isRunning()).toBe(true);
      parent.kill("SIGKILL");
      await vi.waitFor(
        () => {
          expect(isRunning()).toBe(false);
        },
        { timeout: 10_000 },
      );
    } finally {
      spawnSync("kill", ["-9", String(child)]);
    }
  });
});
