import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import path from "node:path";

import { makeCliSandbox, parseEnvelope, parseErrorEnvelope } from "./helpers/cli";

import type { CliSandbox } from "./helpers/cli";

const build = (id: string, platform: string, format: string) => ({
  id,
  projectId: "project-1",
  platform,
  profile: "preview",
  distribution: platform === "macos" ? "developer-id" : "ad-hoc",
  runtimeVersion: null,
  appVersion: "1.0.0",
  buildNumber: "1",
  bundleId: "com.example.app",
  gitRef: null,
  gitCommit: null,
  gitDirty: false,
  message: null,
  metadataJson: "{}",
  fingerprintHash: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  artifact: {
    r2Key: `builds/${id}.${format}`,
    format,
    contentType: "application/octet-stream",
    byteSize: 3,
    sha256: "0".repeat(64),
  },
  installArtifact: null,
});

const BUILDS = [
  build("sim", "ios", "tar.gz"),
  build("ipa", "ios", "ipa"),
  build("mac", "macos", "tar.gz"),
  build("pkg", "macos", "pkg"),
];

const SIMULATORS = JSON.stringify({
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-18-6": [
      { udid: "SIM-OFF", name: "iPhone 16", state: "Shutdown", isAvailable: true },
      { udid: "SIM-OLD", name: "iPhone 15", state: "Shutdown", isAvailable: true },
    ],
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
      { udid: "SIM-ON", name: "iPhone 16", state: "Booted", isAvailable: true },
    ],
  },
});

/** Records its arguments; `simctl list` answers with the simulators above. */
const fakeTool = (name: string) => `#!/bin/sh
echo "${name} $*" >> "$TOOL_LOG"
case "$*" in
  *"list devices"*) cat "$TOOL_LOG.simulators" ;;
esac
`;

const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.app</string></dict></plist>
`;

describe("builds commands for Apple platforms", () => {
  let cli: CliSandbox;
  let server: Server;
  let toolLog: string;
  let env: Readonly<Record<string, string>>;
  let artifact: Buffer;
  let requests: string[];

  beforeAll(async () => {
    cli = makeCliSandbox();
    const appDir = path.join(cli.homeDir, "Example.app");
    mkdirSync(appDir);
    writeFileSync(path.join(appDir, "Info.plist"), INFO_PLIST);
    const archive = path.join(cli.homeDir, "app.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", cli.homeDir, "Example.app"]);
    artifact = readFileSync(archive);

    server = createServer((request, response) => {
      const url = request.url ?? "";
      requests.push(url);
      if (url === "/artifact") {
        response.end(artifact);
        return;
      }
      const [id, link] = url.replace("/api/builds/", "").split("/");
      const body =
        link === undefined
          ? BUILDS.find((item) => item.id === id)
          : {
              token: "example",
              expires: 1_800_000_000,
              artifactUrl: `http://${String(request.headers.host)}/artifact`,
              installUrl: null,
            };
      response.statusCode = body === undefined ? 404 : 200;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(body ?? {}));
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("the test server has no port");
    }

    const authDir = path.join(cli.homeDir, ".better-update");
    mkdirSync(authDir);
    writeFileSync(path.join(authDir, "auth.json"), JSON.stringify({ token: "example" }));
    const binDir = path.join(cli.homeDir, "bin");
    mkdirSync(binDir);
    for (const name of ["xcrun", "open"]) {
      writeFileSync(path.join(binDir, name), fakeTool(name), { mode: 0o755 });
    }
    toolLog = path.join(cli.homeDir, "tools.log");
    writeFileSync(`${toolLog}.simulators`, SIMULATORS);
    // No BETTER_UPDATE_PROJECT_ID: a build id is enough.
    env = {
      PATH: `${binDir}:/usr/bin:/bin`,
      TOOL_LOG: toolLog,
      BETTER_UPDATE_URL: `http://127.0.0.1:${String(address.port)}`,
    };
  });

  beforeEach(() => {
    requests = [];
    writeFileSync(toolLog, "");
  });

  afterAll(() => {
    server.close();
    cli.cleanup();
  });

  const builds = async (...args: readonly string[]) =>
    cli.run(["--json", "builds", ...args], { env });
  const toolCalls = () => readFileSync(toolLog, "utf8").trim().split("\n");

  it("boots a shut-down simulator before installing on it", async () => {
    const result = await builds("run", "sim", "--simulator", "iPhone 15");
    expect(result.exitCode).toBe(0);
    expect(toolCalls()).toStrictEqual([
      "xcrun simctl list devices --json",
      "xcrun simctl bootstatus SIM-OLD -b",
      "open -a Simulator",
      expect.stringMatching(/^xcrun simctl install SIM-OLD .*\/Example\.app$/u),
      "xcrun simctl launch SIM-OLD com.example.app",
    ]);
  });

  it("prefers the booted one of two simulators with the same name", async () => {
    const result = await builds("run", "sim", "--simulator", "iPhone 16");
    expect(result.exitCode).toBe(0);
    expect(toolCalls()).toStrictEqual([
      "xcrun simctl list devices --json",
      expect.stringContaining("xcrun simctl install SIM-ON "),
      "xcrun simctl launch SIM-ON com.example.app",
    ]);
  });

  it.each([
    ["an .ipa with --device alone", "ipa", ["--device"], "Pass --device-id"],
    ["a simulator build with --device-id", "sim", ["--device-id", "DEV-1"], "simulator build"],
  ])("refuses %s before the download", async (_name, id, flags, message) => {
    const result = await builds("run", id, ...flags);
    expect(result.exitCode).toBe(2);
    expect(parseErrorEnvelope(result.stdout).error.message).toContain(message);
    expect(requests).not.toContain("/artifact");
  });

  it.each([
    ["mac", "Example.app"],
    ["pkg", "artifact.pkg"],
  ])("keeps the opened %s build after the command ends", async (id, name) => {
    const result = await builds("run", id);
    expect(result.exitCode).toBe(0);
    const [call = ""] = toolCalls();
    const target = call.replace(/^open (?:-n )?/u, "");
    expect(path.basename(target)).toBe(name);
    expect(existsSync(target)).toBe(true);
    rmSync(path.dirname(target), { recursive: true });
  });

  it("returns the documented install-link fields beside the old labels", async () => {
    const result = await builds("install-link", "ipa");
    const artifactUrl = `${String(env["BETTER_UPDATE_URL"])}/artifact`;
    expect(parseEnvelope(result.stdout)).toMatchObject({
      ok: true,
      data: {
        artifactUrl,
        installUrl: null,
        expires: 1_800_000_000,
        "Artifact URL": artifactUrl,
        "Install URL": "-",
        Expires: "1800000000",
      },
    });
  });

  it("returns the inputs of a re-sign", async () => {
    const result = await builds("resign", "--build", "ipa");
    expect(parseEnvelope(result.stdout)).toMatchObject({
      ok: true,
      command: "builds.resign",
      data: {
        buildId: "ipa",
        artifactUrl: `${String(env["BETTER_UPDATE_URL"])}/artifact`,
        profilePath: null,
        appleTeamIdentifier: null,
      },
    });
  });
});
