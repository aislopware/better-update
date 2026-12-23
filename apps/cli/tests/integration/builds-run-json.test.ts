import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import path from "node:path";

import { makeCliSandbox, parseEnvelope } from "./helpers/cli";

import type { CliSandbox } from "./helpers/cli";

const BUILD = {
  id: "build-1",
  projectId: "project-1",
  platform: "android",
  profile: "preview",
  distribution: "direct",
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
    r2Key: "builds/build-1.apk",
    format: "apk",
    contentType: "application/vnd.android.package-archive",
    byteSize: 3,
    sha256: "0".repeat(64),
  },
  installArtifact: null,
};

/** Serves the three requests `builds run <id>` makes: the build, its links, the artifact. */
const startServer = async (): Promise<{ readonly server: Server; readonly url: string }> => {
  const server = createServer((request, response) => {
    const origin = `http://${String(request.headers.host)}`;
    if (request.url === "/artifact.apk") {
      response.end("apk");
      return;
    }
    const bodies: Readonly<Record<string, unknown>> = {
      "/api/builds/build-1": BUILD,
      "/api/builds/build-1/install-link": {
        token: "example",
        expires: 1,
        artifactUrl: `${origin}/artifact.apk`,
        installUrl: null,
      },
    };
    const body = bodies[request.url ?? ""];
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
  return { server, url: `http://127.0.0.1:${String(address.port)}` };
};

/** Prints to stdout what the real tool prints there. */
const FAKE_ADB = `#!/bin/sh
case "$*" in
  devices) printf 'List of devices attached\\nemulator-5554\\tdevice\\n' ;;
  *install*) echo 'Performing Streamed Install'; echo 'Success' ;;
  *) echo 'Events injected: 1' ;;
esac
`;

describe("builds run --json", () => {
  let cli: CliSandbox;
  let server: Server;
  let env: Readonly<Record<string, string>>;

  beforeAll(async () => {
    cli = makeCliSandbox();
    const started = await startServer();
    ({ server } = started);
    const authDir = path.join(cli.homeDir, ".better-update");
    mkdirSync(authDir);
    writeFileSync(path.join(authDir, "auth.json"), JSON.stringify({ token: "example" }));
    const binDir = path.join(cli.homeDir, "bin");
    mkdirSync(binDir);
    writeFileSync(path.join(binDir, "adb"), FAKE_ADB, { mode: 0o755 });
    env = {
      PATH: `${binDir}:/usr/bin:/bin`,
      BETTER_UPDATE_URL: started.url,
      BETTER_UPDATE_PROJECT_ID: "project-1",
    };
  });

  afterAll(() => {
    server.close();
    cli.cleanup();
  });

  const run = async (...flags: readonly string[]) =>
    cli.run([...flags, "builds", "run", "build-1", "--package", "com.example.app"], { env });

  it("prints only the envelope on stdout; what adb says goes to stderr", async () => {
    const result = await run("--json");
    expect(parseEnvelope(result.stdout)).toMatchObject({
      ok: true,
      command: "builds.run",
      data: { buildId: "build-1", installed: true },
    });
    expect(result.stderr).toContain("Performing Streamed Install");
    expect(result.stderr).toContain("Events injected: 1");
    expect(result.exitCode).toBe(0);
  });

  it("shows adb's own lines on stdout without --json", async () => {
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Performing Streamed Install");
  });
});
