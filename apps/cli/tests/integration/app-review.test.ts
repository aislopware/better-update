import { makeCliSandbox, parseEnvelope } from "./helpers/cli";

import type { CliSandbox } from "./helpers/cli";

/**
 * App Review threads are out of reach for an App Store Connect API key, so these
 * commands take none and, without a saved Apple ID session, say what to do.
 */
describe("app-review needs an Apple ID session", () => {
  let cli: CliSandbox;

  beforeAll(() => {
    cli = makeCliSandbox();
  });

  afterAll(() => {
    cli.cleanup();
  });

  const commands = [
    ["list"],
    ["view", "--thread", "thread-1"],
    ["rejections", "--thread", "thread-1"],
    ["reply", "--thread", "thread-1", "--body", "Thanks"],
  ];

  it.each(commands)("%s asks for the Apple ID login before any API key", async (...leaf) => {
    const result = await cli.run(["--json", "app-review", ...leaf, "--app-id", "1"]);
    expect(result.exitCode).toBe(4);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope).toMatchObject({
      ok: false,
      error: {
        tag: "InteractiveProhibitedError",
        message: expect.stringContaining("an App Store Connect API key does not work"),
      },
    });
  });

  it.each(commands)("%s rejects --asc-api-key-id", async (...leaf) => {
    const result = await cli.run(["app-review", ...leaf, "--asc-api-key-id", "key-1"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("--asc-api-key-id");
  });
});
