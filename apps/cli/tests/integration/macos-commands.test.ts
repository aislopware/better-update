import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { makeCliSandbox, parseEnvelope, parseErrorEnvelope } from "./helpers/cli";

import type { CliSandbox } from "./helpers/cli";

/** What `codesign -dvvv` prints for an app ready for Developer ID distribution. */
const SIGNED = [
  "Identifier=com.example.app",
  "CodeDirectory v=20500 size=307 flags=0x10000(runtime) hashes=4+2 location=embedded",
  "Authority=Developer ID Application: Example Corp (ABCDE12345)",
  "Timestamp=5 Oct 2026 at 15:14:06",
  "TeamIdentifier=ABCDE12345",
].join("\n");

/**
 * The server is unroutable, so a command that reaches for a certificate or a
 * notary key fails with a network error: succeeding, or failing with another
 * error, proves it did not.
 */
describe("macOS and desktop commands before any credential is used", () => {
  let cli: CliSandbox;
  let env: Readonly<Record<string, string>> = {};

  beforeAll(() => {
    cli = makeCliSandbox();
    mkdirSync(path.join(cli.homeDir, ".better-update"));
    writeFileSync(
      path.join(cli.homeDir, ".better-update", "auth.json"),
      JSON.stringify({ token: "example-token" }),
    );
    const tools = path.join(cli.homeDir, "tools");
    mkdirSync(tools);
    const scripts = {
      codesign: `case "$*" in *--entitlements*) ;; *) echo '${SIGNED}' >&2 ;; esac`,
      ditto: 'for last; do :; done; echo zip > "$last"',
    };
    for (const [name, body] of Object.entries(scripts)) {
      writeFileSync(path.join(tools, name), `#!/bin/sh\n${body}\n`);
      chmodSync(path.join(tools, name), 0o755);
    }
    env = { PATH: `${tools}:${process.env["PATH"] ?? ""}` };

    mkdirSync(path.join(cli.cwd, "My.app", "Contents"), { recursive: true });
    writeFileSync(
      path.join(cli.cwd, "My.app", "Contents", "Info.plist"),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.app</string></dict></plist>',
    );
    writeFileSync(path.join(cli.cwd, "tool"), "binary");
    writeFileSync(path.join(cli.cwd, "My.dmg"), "dmg");
  });

  afterAll(() => {
    cli.cleanup();
  });

  it("packages a signed app as a zip without a certificate", async () => {
    const result = await cli.run(
      ["--json", "macos", "package", "My.app", "--format", "zip", "--no-notarize"],
      { env },
    );
    expect(result.exitCode).toBe(0);
    expect(parseEnvelope(result.stdout)).toMatchObject({ data: { format: "zip" } });
  });

  it("refuses to notarize a bare binary before signing it", async () => {
    const result = await cli.run(["--json", "macos", "sign", "tool", "--notarize"], { env });
    const { error } = parseErrorEnvelope(result.stdout);
    expect(error.tag).toBe("CodesignError");
    expect(error.message).toContain("ditto -c -k --keepParent");
  });

  it("reports an incomplete --apple-id before signing, for a target it can notarize", async () => {
    const result = await cli.run(
      ["--json", "macos", "sign", "My.dmg", "--notarize", "--apple-id", "dev@example.com"],
      { env },
    );
    const { error } = parseErrorEnvelope(result.stdout);
    expect(error.tag).toBe("NotarizationError");
    expect(error.message).toContain("--team-id");
  });

  it("marks a release critical from its id alone", async () => {
    const result = await cli.run(["--json", "macos", "release", "critical", "release-1"], { env });
    // Past the parser and on to the (unreachable) server.
    expect(result.exitCode).not.toBe(2);
    expect(parseErrorEnvelope(result.stdout).error.tag).not.toBe("UsageError");
  });
});
