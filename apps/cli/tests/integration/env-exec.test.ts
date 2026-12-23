import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import path from "node:path";

import { makeCliSandbox, parseErrorEnvelope } from "./helpers/cli";

import type { CliSandbox } from "./helpers/cli";

describe("env exec: operands after `--`", () => {
  let cli: CliSandbox;

  beforeAll(() => {
    cli = makeCliSandbox();
  });

  afterAll(() => {
    cli.cleanup();
  });

  it("without `--` the command is missing (InvalidArgumentError, exit 2)", async () => {
    const result = await cli.run(["--json", "env", "exec", "production"]);
    expect(result.exitCode).toBe(2);
    const envelope = parseErrorEnvelope(result.stdout);
    expect(envelope.error.tag).toBe("InvalidArgumentError");
    expect(envelope.error.message).toContain("Pass the command after `--`");
  });

  it("`<environment> -- <cmd>` reaches project resolution (the operands are not parsed as flags)", async () => {
    const result = await cli.run([
      "--json",
      "env",
      "exec",
      "production",
      "--",
      "node",
      "--version",
      "--json",
    ]);
    expect(result.exitCode).toBe(4);
    expect(parseErrorEnvelope(result.stdout).error.tag).toBe("ProjectNotLinkedError");
  });

  it("`--profile <p> -- <cmd>` needs no environment positional", async () => {
    const result = await cli.run(["--json", "env", "exec", "--profile", "preview", "--", "true"]);
    expect(result.exitCode).toBe(2);
    const envelope = parseErrorEnvelope(result.stdout);
    expect(envelope.error.tag).toBe("BuildProfileError");
    expect(envelope.error.message).toContain("eas.json");
  });

  it("flags after `--` never leak into the CLI parser", async () => {
    const result = await cli.run([
      "env",
      "exec",
      "production",
      "--",
      "cmd",
      "--definitely-not-a-flag",
    ]);
    expect(result.exitCode).toBe(4);
    expect(result.stderr).not.toContain("Unrecognized flag");
  });
});

describe("env exec: the wrapped command", () => {
  let cli: CliSandbox;
  let server: Server;
  let url: string;

  beforeAll(async () => {
    cli = makeCliSandbox();
    const authDir = path.join(cli.homeDir, ".better-update");
    mkdirSync(authDir);
    writeFileSync(path.join(authDir, "auth.json"), JSON.stringify({ token: "example" }));
    // Knows no project, so every run also takes the path without variables.
    server = createServer((_request, response) => {
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("the test server has no port");
    }
    url = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(() => {
    server.close();
    cli.cleanup();
  });

  const exec = async (...command: readonly string[]) =>
    cli.run(["env", "exec", "production", "--", ...command], {
      env: { BETTER_UPDATE_PROJECT_ID: "project-1", BETTER_UPDATE_URL: url },
    });

  it("owns stdout; the missing variables are reported on stderr", async () => {
    const result = await exec("sh", "-c", "echo product; exit 3");
    expect(result.stdout).toBe("product\n");
    expect(result.stderr).toMatch(
      /^Warning: running without the "production" environment variables: .+/u,
    );
    expect(result.exitCode).toBe(3);
  });

  it("exits 127 with one line when the command does not exist", async () => {
    const result = await exec("bu-no-such-command");
    expect(result.exitCode).toBe(127);
    expect(result.stdout).toBe("");
    expect(result.stderr.trimEnd().split("\n").at(-1)).toBe(
      'Could not run "bu-no-such-command": command not found.',
    );
  });

  it("exits 126 when the command is not executable", async () => {
    const script = path.join(cli.cwd, "not-executable.sh");
    writeFileSync(script, "#!/bin/sh\n");
    chmodSync(script, 0o644);
    const result = await exec(script);
    expect(result.exitCode).toBe(126);
    expect(result.stderr).toContain(`Could not run "${script}": permission denied.`);
  });

  it("exits 128+n without a stack trace when a signal ends the command", async () => {
    const result = await exec("sh", "-c", "kill -TERM $$");
    expect(result.exitCode).toBe(143);
    expect(result.stderr.trimEnd().split("\n")).toHaveLength(1);
  });
});
