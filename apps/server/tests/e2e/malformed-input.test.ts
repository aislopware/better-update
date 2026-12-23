import { env } from "cloudflare:workers";

import { branchIdOf, createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, post, postRaw } = setupE2EWorker();

const plist = (inner: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">${inner}</plist>`;

const nestedArrays = (depth: number) => `${"<array>".repeat(depth)}${"</array>".repeat(depth)}`;

/** `{"a":{"a":...}}`, as text: `JSON.stringify` overflows on it like the code under test. */
const nestedJson = (depth: number) => `${'{"a":'.repeat(depth)}{}${"}".repeat(depth)}`;

describe("malformed input is the caller's error", () => {
  let owner: { cookie: string };
  let projectId: string;

  beforeAll(async () => {
    const org = await createOrg("malformed-input");
    ({ owner } = org);
    projectId = await org.createProject("malformed-input");
  });

  const postJson = async (path: string, json: string) =>
    postRaw(path, json, { "content-type": "application/json", ...owner });

  const uploadProfile = async (entries: string) =>
    post(
      "/api/apple/provisioning-profiles",
      {
        profileBase64: btoa(
          plist(
            `<dict><key>UUID</key><string>11111111-1111-4111-8111-111111111111</string><key>Name</key><string>Example</string><key>TeamIdentifier</key><array><string>AAAAAAAAAA</string></array><key>Entitlements</key><dict><key>application-identifier</key><string>AAAAAAAAAA.com.example.app</string></dict>${entries}</dict>`,
          ),
        ),
      },
      owner,
    );

  it("refuses a deeply nested device registration callback", async () => {
    const response = await postRaw(
      `/register-device/${crypto.randomUUID()}/callback`,
      plist(nestedArrays(20_000)),
    );
    expect(response.status).toBe(400);
  });

  it("refuses a deeply nested provisioning profile", async () => {
    const response = await uploadProfile(`<key>Nested</key>${nestedArrays(20_000)}`);
    expect(response.status).toBe(400);
  });

  it.each(["<date>soon</date>", "<date></date>", "<date/>", "<date>999999-01-01T00:00:00Z</date>"])(
    "refuses a provisioning profile that expires on %s",
    async (expiry) => {
      const response = await uploadProfile(`<key>ExpirationDate</key>${expiry}`);
      expect(response.status).toBe(400);
    },
  );

  it("stores no expiry for a provisioning profile that has it as text", async () => {
    const response = await uploadProfile("<key>ExpirationDate</key><string>soon</string>");
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ validUntil: null });
  });

  describe("half a surrogate pair", () => {
    it("is refused in a one-time token", async () => {
      const response = await post("/api/auth/one-time-token/verify", { token: "\uD800" });
      expect(response.status).toBe(400);
    });

    it.each(["fromUpdateId", "toUpdateId", "runtimeVersion"])(
      "is refused in the %s of a patch upload",
      async (field) => {
        const patch = {
          projectId,
          runtimeVersion: "1.0.0",
          platform: "ios",
          fromUpdateId: "from",
          toUpdateId: "to",
        };
        const response = await post(
          "/api/assets/patch-upload",
          { ...patch, [field]: "x\uDFFF" },
          owner,
        );
        expect(response.status).toBe(400);
      },
    );
  });

  describe("deeply nested JSON", () => {
    const update = (extra: string, more = "") =>
      `{"projectId":"${projectId}","branch":"main","runtimeVersion":"1.0.0","platform":"ios","message":"m","groupId":"nested","assets":[{"key":"bundle","hash":"h","isLaunch":true}],"metadata":{},"extra":${extra}${more}}`;
    const build = (metadata: string) =>
      `{"projectId":"${projectId}","platform":"ios","distribution":"ad-hoc","artifactFormat":"ipa","sha256":"${"a".repeat(64)}","byteSize":1,"metadata":${metadata}}`;

    it.each([65, 6000, 100_000])("refuses build metadata nested %i levels", async (depth) => {
      const response = await postJson("/api/builds", build(nestedJson(depth)));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        message: expect.stringMatching(/metadata: .*nested/u),
      });
    });

    it.each([65, 100_000])("refuses an update's extra nested %i levels", async (depth) => {
      const response = await postJson("/api/updates", update(nestedJson(depth)));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        message: expect.stringMatching(/extra: .*nested/u),
      });
    });

    it("refuses a manifest body whose extra is nested too deeply", async () => {
      const manifest = `{"id":"5c1f9a2e-7d3b-4e8a-9b6c-2f4d8e1a3c5b","createdAt":"2026-04-13T10:00:00.000Z","runtimeVersion":"1.0.0","launchAsset":{"key":"bundle","hash":"h","url":"https://cdn.example.com/h"},"assets":[],"metadata":{},"extra":{"a":${nestedJson(6000)}}}`;
      const response = await postJson(
        "/api/updates",
        update('{"a":{}}', `,"manifestBody":${JSON.stringify(manifest)}`),
      );
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        message: expect.stringMatching(/manifestBody.extra .*nested/u),
      });
    });

    it("accepts what an app config nests", async () => {
      const response = await postJson("/api/builds", build(nestedJson(30)));
      expect(response.status).toBe(201);
    });
  });
});

describe("the name of a new channel", () => {
  // No header value can carry these, so no device would ever ask for the channel.
  const UNSENDABLE = [" beta", "beta ", "beta\u00A0", "be\nta", "\u0000beta", "beta\u007F"];

  let org: Awaited<ReturnType<typeof createOrg>>;
  let projectId: string;

  beforeAll(async () => {
    org = await createOrg("channel-names");
    projectId = await org.createProject("channel-names");
  });

  const namesIn = async (table: "branches" | "channels") => {
    const { results } = await env.DB.prepare(
      `SELECT "name" FROM "${table}" WHERE "project_id" = ? AND "is_builtin" = 0 ORDER BY "name"`,
    )
      .bind(projectId)
      .all<{ name: string }>();
    return results.map((row) => row.name);
  };

  const publish = async (branch: string) =>
    post(
      "/api/updates",
      {
        projectId,
        branch,
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "seeded",
        groupId: crypto.randomUUID(),
        metadata: {},
        assets: [],
        isRollback: true,
      },
      org.owner,
    );

  it.each(UNSENDABLE)("cannot be %j when the channel is created", async (name) => {
    const branchId = await branchIdOf(projectId, "production");
    const response = await post("/api/channels", { projectId, name, branchId }, org.owner);
    expect(response.status).toBe(400);
    await expect(namesIn("channels")).resolves.toStrictEqual([]);
  });

  it.each(UNSENDABLE)("cannot be %j when a publish would create it", async (name) => {
    const response = await publish(name);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      message: expect.stringContaining("whitespace"),
    });
    await expect(namesIn("branches")).resolves.toStrictEqual([]);
    await expect(namesIn("channels")).resolves.toStrictEqual([]);
  });

  it("is not checked for a channel that is there already", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "branches" ("id", "project_id", "name", "created_at") VALUES ('old-branch', ?, 'old ', '2025-01-01T00:00:00.000Z')`,
      ).bind(projectId),
      env.DB.prepare(
        `INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "created_at") VALUES ('old-channel', ?, 'old ', 'old-branch', '2025-01-01T00:00:00.000Z')`,
      ).bind(projectId),
    ]);
    const response = await publish("old ");
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ branchId: "old-branch" });
  });

  it("may hold a space inside", async () => {
    const branchId = await branchIdOf(projectId, "production");
    const name = "pull request 12";
    const response = await post("/api/channels", { projectId, name, branchId }, org.owner);
    expect(response.status).toBe(201);
    const channels = await get(`/api/channels?projectId=${projectId}&query=request`, org.owner);
    await expect(channels.json()).resolves.toMatchObject({ items: [{ name }] });
  });
});
