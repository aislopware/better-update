import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import path from "node:path";

import { makeCliSandbox, parseEnvelope } from "./helpers/cli";

import type { CliSandbox } from "./helpers/cli";

const SUBMISSION = {
  id: "submission-1",
  organizationId: "organization-1",
  projectId: "project-1",
  platform: "ios",
  profileName: "production",
  archiveSource: "path",
  buildId: null,
  archiveUrl: "app.ipa",
  iosConfig: null,
  androidConfig: null,
  metadataComplete: true,
  buildVersion: null,
  initiatingUserId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

/** Records submissions, or refuses them once `refuse` is set. */
const startServer = async (state: { refuse: boolean }) => {
  const server = createServer((request, response) => {
    request.resume();
    const isRecord =
      request.method === "POST" && request.url === "/api/projects/project-1/submissions";
    response.setHeader("content-type", "application/json");
    if (!isRecord) {
      response.statusCode = 404;
      response.end("{}");
      return;
    }
    response.statusCode = state.refuse ? 403 : 201;
    response.end(
      JSON.stringify(state.refuse ? { _tag: "Forbidden", message: "not allowed" } : SUBMISSION),
    );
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

describe("submit --json", () => {
  const state = { refuse: false };
  let cli: CliSandbox;
  let server: Server;
  let env: Readonly<Record<string, string>>;

  beforeAll(async () => {
    cli = makeCliSandbox();
    const started = await startServer(state);
    ({ server } = started);
    const authDir = path.join(cli.homeDir, ".better-update");
    mkdirSync(authDir);
    writeFileSync(path.join(authDir, "auth.json"), JSON.stringify({ token: "example" }));
    // Stands in for `xcrun altool`: every upload succeeds.
    const binDir = path.join(cli.homeDir, "bin");
    mkdirSync(binDir);
    writeFileSync(path.join(binDir, "xcrun"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(path.join(cli.cwd, "app.ipa"), "ipa");
    writeFileSync(
      path.join(cli.cwd, "eas.json"),
      JSON.stringify({
        submit: {
          production: { ios: { bundleIdentifier: "com.example.app", appleId: "dev@example.com" } },
        },
      }),
    );
    env = {
      PATH: `${binDir}:/usr/bin:/bin`,
      BETTER_UPDATE_URL: started.url,
      BETTER_UPDATE_PROJECT_ID: "project-1",
    };
  });

  beforeEach(() => {
    state.refuse = false;
  });

  afterAll(() => {
    server.close();
    cli.cleanup();
  });

  const submit = async (extraEnv: Readonly<Record<string, string>>) =>
    cli.run(["--json", "submit", "--platform", "ios", "--path", "app.ipa"], {
      env: { ...env, ...extraEnv },
    });

  const PASSWORD = { EXPO_APPLE_APP_SPECIFIC_PASSWORD: "abcd-efgh-ijkl-mnop" };

  it("prints the recorded submission as its only document", async () => {
    const result = await submit(PASSWORD);
    expect(parseEnvelope(result.stdout)).toMatchObject({
      ok: true,
      command: "submit",
      data: { status: "submitted", submission: { id: "submission-1" } },
    });
    expect(result.exitCode).toBe(0);
  });

  it("exits 5 when it has no credentials to upload with", async () => {
    const result = await submit({});
    expect(parseEnvelope(result.stdout)).toMatchObject({
      ok: false,
      command: "submit",
      error: { code: 5, tag: "MissingCredentialsError" },
    });
    expect(result.exitCode).toBe(5);
  });

  it("says the binary is on the store when the server refuses the record", async () => {
    state.refuse = true;
    const result = await submit(PASSWORD);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope).toMatchObject({ ok: false, data: { uploaded: true, platform: "ios" } });
    expect(JSON.stringify(envelope)).toContain("already on App Store Connect");
    expect(result.exitCode).toBe(1);
  });
});
