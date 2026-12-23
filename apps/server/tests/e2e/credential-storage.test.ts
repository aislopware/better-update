import { toBase64 } from "@better-update/encoding";
import { env } from "cloudflare:workers";

import { callWith, interleave, withFailing, withLostReply } from "../helpers/binding-faults";
import { credentialEnvelope } from "../helpers/credential-envelope";
import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, post } = setupE2EWorker();

const TEAM = "EXMPL12345";

const provisioningProfile = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>TeamIdentifier</key><array><string>${TEAM}</string></array>
  <key>application-identifier</key><string>${TEAM}.com.example.app</string>
  <key>Name</key><string>Example</string>
  <key>UUID</key><string>99999999-8888-4777-8666-555555555555</string>
  <key>ExpirationDate</key><date>2030-01-01T00:00:00Z</date>
</dict></plist>`;

const certificate = {
  appleTeamIdentifier: TEAM,
  validFrom: "2026-01-01T00:00:00Z",
  validUntil: "2028-01-01T00:00:00Z",
};

const sealedCredentials = [
  {
    path: "/api/apple/distribution-certificates",
    table: "apple_distribution_certificates",
    body: { ...certificate, serialNumber: "DIST0001" },
  },
  {
    path: "/api/apple/push-certificates",
    table: "apple_push_certificates",
    body: { ...certificate, serialNumber: "PUSH0001", bundleIdentifier: "com.example.app" },
  },
  {
    path: "/api/apple/pay-certificates",
    table: "apple_pay_certificates",
    body: {
      ...certificate,
      serialNumber: "PAYS0001",
      merchantIdentifier: "merchant.com.example.pay",
    },
  },
  {
    path: "/api/apple/pass-type-certificates",
    table: "apple_pass_type_certificates",
    body: { ...certificate, serialNumber: "PASS0001", passTypeIdentifier: "pass.com.example.app" },
  },
  {
    path: "/api/apple/push-keys",
    table: "apple_push_keys",
    body: { appleTeamIdentifier: TEAM, keyId: "PUSHKEY001" },
  },
  {
    path: "/api/apple/asc-api-keys",
    table: "asc_api_keys",
    body: { name: "CI", keyId: "ASCKEY0001", issuerId: "00000000-0000-4000-8000-000000000001" },
  },
  {
    path: "/api/google/service-account-keys",
    table: "google_service_account_keys",
    body: {
      clientEmail: "ci@example.com",
      privateKeyId: "0123456789ab",
      googleProjectId: "example-project",
    },
  },
  {
    path: "/api/android/upload-keystores",
    table: "android_upload_keystores",
    body: { name: "Release", keyAlias: "upload", validUntil: "2036-01-01T00:00:00Z" },
  },
];

// A credential is a row and an encrypted file only that row names. Neither may
// outlive the other, whatever happens between the two writes.
describe("the files of credentials", () => {
  let auth: { cookie: string };

  beforeAll(async () => {
    ({ owner: auth } = await createOrg("credential-storage"));
  });

  const filesOf = async (): Promise<readonly string[]> => {
    const { objects } = await env.CREDENTIAL_ARTIFACTS.list();
    return objects.map((object) => object.key).toSorted();
  };

  const keysOf = async (table: string): Promise<readonly string[]> => {
    const { results } = await env.DB.prepare(`SELECT "r2_key" FROM "${table}"`).all<{
      r2_key: string;
    }>();
    return results.map((row) => row.r2_key);
  };

  const storedIds = async (table: string): Promise<readonly string[]> => {
    const { results } = await env.DB.prepare(`SELECT "id" FROM "${table}"`).all<{ id: string }>();
    return results.map((row) => row.id);
  };

  const deleteAfterAFailure = async (path: string, id: string) => {
    const remove = async () => del(`${path}/${id}`, auth);
    const first = await withFailing(callWith("r2 delete"), remove);
    const second = await remove();
    return [first.status, second.status];
  };

  describe.each(sealedCredentials)("$path", ({ path, table, body }) => {
    const upload = async (envelope: object = credentialEnvelope()) =>
      post(path, { ...body, ...envelope }, auth);

    it("keeps the file when the row is stored but the answer is lost", async () => {
      const lost = await withLostReply(callWith(`insert into "${table}"`), upload);
      expect(lost.status).toBe(500);
      const keys = await keysOf(table);
      expect(keys).toHaveLength(1);
      await expect(filesOf()).resolves.toStrictEqual(keys);
    });

    it("keeps no file when the row is refused or not stored", async () => {
      const before = await filesOf();
      const [id] = await storedIds(table);
      const refused = await upload({ ...credentialEnvelope(), id });
      expect(refused.status).toBe(409);
      const failed = await withFailing(callWith(`insert into "${table}"`), upload);
      expect(failed.status).toBe(500);
      await expect(filesOf()).resolves.toStrictEqual(before);
    });

    it("can be deleted after its file could not be deleted at first", async () => {
      const [id] = await storedIds(table);
      await expect(deleteAfterAFailure(path, String(id))).resolves.toStrictEqual([500, 200]);
      await expect(keysOf(table)).resolves.toStrictEqual([]);
      await expect(filesOf()).resolves.toStrictEqual([]);
    });
  });

  describe("/api/apple/provisioning-profiles", () => {
    const path = "/api/apple/provisioning-profiles";
    const table = "apple_provisioning_profiles";
    const upload = async () =>
      post(path, { profileBase64: toBase64(new TextEncoder().encode(provisioningProfile)) }, auth);

    it("keeps only the new file of a replaced profile whose answer is lost", async () => {
      const first = await upload();
      expect(first.status).toBe(201);
      const lost = await withLostReply(callWith(`insert into "${table}"`), upload);
      expect(lost.status).toBe(500);
      const files = await filesOf();
      expect(files.filter((key) => key.startsWith("apple-provisioning-profiles/"))).toStrictEqual(
        await keysOf(table),
      );
    });

    it("can be deleted after its file could not be deleted at first", async () => {
      const [id] = await storedIds(table);
      const [key] = await keysOf(table);
      await expect(deleteAfterAFailure(path, String(id))).resolves.toStrictEqual([500, 200]);
      await expect(keysOf(table)).resolves.toStrictEqual([]);
      await expect(filesOf()).resolves.not.toContain(key);
    });
  });

  it("answers 409 when the Apple team is deleted before the row is stored", async () => {
    const before = await filesOf();
    const [response] = await interleave(
      callWith('insert into "apple_push_keys"'),
      async () =>
        post(
          "/api/apple/push-keys",
          { ...credentialEnvelope(), appleTeamIdentifier: TEAM, keyId: "PUSHKEY002" },
          auth,
        ),
      async () => env.DB.prepare(`DELETE FROM "apple_teams"`).run(),
    );
    expect(response.status).toBe(409);
    await expect(filesOf()).resolves.toStrictEqual(before);
  });
});
