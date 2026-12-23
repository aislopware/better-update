import { createHash } from "node:crypto";

import { env } from "cloudflare:workers";

import { seedAssetObject, setupE2EWorker } from "../helpers/e2e-worker-pool";
import { testAsset } from "../helpers/test-asset";

/**
 * Assets are one table for every organization, keyed by a hash the client
 * sends. These flows check that a publisher cannot put other content under a
 * hash, and that a row which already holds other content is repaired by the
 * publisher whose content the hash names.
 */
const { parseCookies, post, postNoBody } = setupE2EWorker();

const suffix = crypto.randomUUID().slice(0, 8);
const contentType = "application/javascript";

const session = { cookies: "", projectId: "" };

const upload = async (assets: readonly unknown[]) =>
  post("/api/assets/upload", { projectId: session.projectId, assets }, { cookie: session.cookies });

const finalize = async (hash: string) =>
  postNoBody(`/api/assets/${hash}/finalize`, { cookie: session.cookies });

/** A row as an older server could have stored it: its checksum is another file's. */
const plantRow = async (params: {
  readonly hash: string;
  readonly content: string;
  readonly byteSize: number;
}) =>
  env.DB.prepare(
    `INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "content_checksum", "created_at") VALUES (?, ?, 'js', ?, ?, ?, '2026-01-01T00:00:00.000Z')`,
  )
    .bind(
      params.hash,
      contentType,
      params.byteSize,
      `assets/${params.hash}`,
      testAsset(params.content).contentChecksum,
    )
    .run();

const storedRow = async (hash: string) =>
  env.DB.prepare(
    `SELECT "content_type", "file_ext", "byte_size", "content_checksum" FROM "assets" WHERE "hash" = ?`,
  )
    .bind(hash)
    .first<{
      content_type: string;
      file_ext: string;
      byte_size: number;
      content_checksum: string;
    }>();

const messageOf = async (response: Response) => {
  const { message } = await response.json<{ message: string }>();
  return message;
};

beforeAll(async () => {
  const signup = await post("/api/auth/sign-up/email", {
    name: "Asset Integrity User",
    email: `asset-integrity-${suffix}@example.com`,
    password: "SecureP@ss123",
  });
  session.cookies = parseCookies(signup);
  const org = await post(
    "/api/auth/organization/create",
    { name: "Asset Integrity Org", slug: `asset-integrity-${suffix}` },
    { cookie: session.cookies },
  );
  const { id: organizationId } = await org.json();
  session.cookies = parseCookies(org) || session.cookies;
  const active = await post(
    "/api/auth/organization/set-active",
    { organizationId },
    { cookie: session.cookies },
  );
  session.cookies = parseCookies(active) || session.cookies;
  const project = await post(
    "/api/projects",
    { name: "Asset Integrity Project", slug: `asset-integrity-${suffix}` },
    { cookie: session.cookies },
  );
  expect(project.status).toBe(201);
  const { id: projectId } = await project.json();
  session.projectId = projectId;
});

describe("asset registration", () => {
  it("refuses a hash that names other content", async () => {
    const victim = testAsset(`victim ${suffix}`);
    const planted = { ...victim, contentChecksum: testAsset("evil").contentChecksum };

    const response = await upload([testAsset(`innocent ${suffix}`), planted]);

    expect(response.status).toBe(400);
    await expect(messageOf(response)).resolves.toContain(victim.hash);
    await expect(storedRow(victim.hash)).resolves.toBeNull();
  });

  it("refuses the text behind a hash, uploaded with the file's checksum as its hash", async () => {
    const victimContent = `victim text ${suffix}`;
    const victim = testAsset(victimContent);
    const contentHex = createHash("sha256").update(victimContent).digest("hex");
    const attackText = `${contentType}\0${contentHex}`;
    // This file's own SHA-256 is the victim's hash.
    expect(testAsset(attackText).contentChecksum).toBe(victim.hash);

    const response = await upload([{ ...victim, contentChecksum: victim.hash }]);

    expect(response.status).toBe(400);
    await expect(storedRow(victim.hash)).resolves.toBeNull();
  });

  it("asks for the checksum when it is missing", async () => {
    const { contentChecksum: _omitted, ...withoutChecksum } = testAsset(`no checksum ${suffix}`);
    const response = await upload([withoutChecksum]);
    expect(response.status).toBe(400);
    await expect(messageOf(response)).resolves.toBe(
      "contentChecksum is required. Upgrade the CLI.",
    );
  });

  it("accepts the same file under another extension", async () => {
    const content = `photo ${suffix}`;
    const jpeg = testAsset(content, { contentType: "image/jpeg", fileExt: "jpeg" });
    const first = await upload([jpeg]);
    expect(first.status).toBe(201);
    await seedAssetObject({ hash: jpeg.hash, content, contentType: "image/jpeg" });
    const finalized = await finalize(jpeg.hash);
    expect(finalized.status).toBe(200);

    const response = await upload([
      { ...jpeg, fileExt: "jpg" },
      { ...jpeg, fileExt: "JPG" },
    ]);

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toStrictEqual({
      uploaded: [],
      deduplicated: [jpeg.hash],
    });
  });
});

describe("stored rows that do not match their hash", () => {
  it.each([
    { state: "unfinished", byteSize: 0 },
    { state: "finished", byteSize: 4 },
  ])("replaces a planted $state row with the real publisher's content", async ({ byteSize }) => {
    const content = `real bundle ${byteSize} ${suffix}`;
    const asset = testAsset(content);
    await plantRow({ hash: asset.hash, content: "evil", byteSize });
    await seedAssetObject({ hash: asset.hash, content: "evil", contentType });

    const response = await upload([asset]);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.deduplicated).toStrictEqual([]);
    expect(body.uploaded.map((entry: { hash: string }) => entry.hash)).toStrictEqual([asset.hash]);
    await expect(storedRow(asset.hash)).resolves.toStrictEqual({
      content_type: contentType,
      file_ext: "js",
      byte_size: 0,
      content_checksum: asset.contentChecksum,
    });

    // The planted bytes are still in R2 and must not be accepted for the row.
    const early = await finalize(asset.hash);
    expect(early.status).toBe(400);

    await seedAssetObject({ hash: asset.hash, content, contentType });
    const finalized = await finalize(asset.hash);
    expect(finalized.status).toBe(200);
    await expect(finalized.json()).resolves.toMatchObject({ byteSize: content.length });

    const again = await upload([asset]);
    await expect(again.json()).resolves.toStrictEqual({
      uploaded: [],
      deduplicated: [asset.hash],
    });
  });

  it("does not finalize a planted unfinished row", async () => {
    const { hash } = testAsset(`never published ${suffix}`);
    await plantRow({ hash, content: "evil", byteSize: 0 });
    await seedAssetObject({ hash, content: "evil", contentType });

    const response = await finalize(hash);

    expect(response.status).toBe(400);
    await expect(messageOf(response)).resolves.toBe(
      "Register this asset again with a current CLI.",
    );
    await expect(storedRow(hash)).resolves.toMatchObject({ byte_size: 0 });
  });

  it("leaves a finished row of the older form alone", async () => {
    // The hash is the file's own checksum, as servers before the derived hash
    // stored it. Published updates still point at such rows.
    const content = `old form ${suffix}`;
    const { contentChecksum: hash } = testAsset(content);
    await plantRow({ hash, content, byteSize: content.length });

    const finalized = await finalize(hash);

    expect(finalized.status).toBe(200);
    await expect(storedRow(hash)).resolves.toMatchObject({
      byte_size: content.length,
      content_checksum: hash,
    });
  });
});
