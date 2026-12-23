import { writeFileSync } from "node:fs";
import path from "node:path";

import { makeCliSandbox, parseEnvelope, parseErrorEnvelope } from "./helpers/cli";

import type { CliSandbox } from "./helpers/cli";

const PROJECT_ID = "project-1";

/** Prints in every way that writes to stdout by default. */
const CHATTY_CONFIG = `console.log("config: log");
console.info("config: info");
console.debug("config: debug");
console.table([{ config: "table" }]);
process.stdout.write("config: stream\\n");
module.exports = {
  name: "Example",
  slug: "example",
  extra: { betterUpdate: { projectId: "${PROJECT_ID}" } },
};
`;

describe("an app.config.js that prints", () => {
  let cli: CliSandbox;

  beforeAll(() => {
    cli = makeCliSandbox();
    writeFileSync(
      path.join(cli.cwd, "package.json"),
      JSON.stringify({ name: "example", version: "1.0.0" }),
    );
    writeFileSync(path.join(cli.cwd, "app.config.js"), CHATTY_CONFIG);
  });

  afterAll(() => {
    cli.cleanup();
  });

  it("leaves only the envelope on stdout in --json mode", async () => {
    const result = await cli.run(["--json", "doctor"]);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope).toMatchObject({ ok: true, command: "doctor" });
    // The config was really evaluated, and its lines are not lost.
    expect(JSON.stringify(envelope)).toContain(`projectId=${PROJECT_ID}`);
    for (const line of [
      "config: log",
      "config: info",
      "config: debug",
      "table",
      "config: stream",
    ]) {
      expect(result.stderr).toContain(line);
    }
  });

  it("still prints on stdout without --json", async () => {
    const result = await cli.run(["doctor"]);
    expect(result.stdout).toContain("config: log");
  });
});

describe("an app.config.js that ends the process", () => {
  let cli: CliSandbox;

  beforeEach(() => {
    cli = makeCliSandbox();
    writeFileSync(
      path.join(cli.cwd, "package.json"),
      JSON.stringify({ name: "example", version: "1.0.0" }),
    );
  });

  afterEach(() => {
    cli.cleanup();
  });

  it.each([
    ["exits with success", `process.exit(0);`],
    // 3 would tell a script to log in.
    ["exits with a code that means something else here", `process.exit(3);`],
    ["rejects a promise nobody awaits", `Promise.reject(new Error("late")); ${CHATTY_CONFIG}`],
    [
      "throws after it returned",
      `queueMicrotask(() => { throw new Error("late"); }); ${CHATTY_CONFIG}`,
    ],
  ])("still yields an error envelope when it %s", async (_case, config) => {
    writeFileSync(path.join(cli.cwd, "app.config.js"), config);
    const result = await cli.run(["--json", "status"]);
    expect(parseErrorEnvelope(result.stdout)).toMatchObject({
      command: "status",
      error: { code: 1, tag: "EarlyExitError", message: expect.stringContaining("app.config.js") },
    });
    expect(result.exitCode).toBe(1);
  });

  it("does not pass for success without --json either", async () => {
    writeFileSync(path.join(cli.cwd, "app.config.js"), "process.exit(0);");
    const result = await cli.run(["status"]);
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain("The command was cut short");
  });
});
