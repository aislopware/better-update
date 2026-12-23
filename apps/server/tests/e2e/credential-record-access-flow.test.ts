import { toBase64 } from "@better-update/encoding";

import { credentialEnvelope } from "../helpers/credential-envelope";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, parseCookies, post, put } = setupE2EWorker();

const TEAM = "RECRD12345";

const profileBase64 = (bundleIdentifier: string, name: string): string =>
  toBase64(
    new TextEncoder().encode(`<?xml version="1.0"?>
<plist version="1.0"><dict>
  <key>Name</key><string>${name}</string>
  <key>UUID</key><string>11111111-2222-3333-4444-555555555555</string>
  <key>TeamIdentifier</key><array><string>${TEAM}</string></array>
  <key>TeamName</key><string>Example Team</string>
  <key>application-identifier</key><string>${TEAM}.${bundleIdentifier}</string>
</dict></plist>`),
  );

describe("Credential record access flow", () => {
  let admin: Record<string, string>;
  let developer: Record<string, string>;
  let maintainer: Record<string, string>;
  let projectAId: string;
  let projectBId: string;

  const uploadProfile = async (
    headers: Record<string, string>,
    name: string,
    extra: Record<string, unknown> = {},
  ) =>
    post(
      "/api/apple/provisioning-profiles",
      { profileBase64: profileBase64("com.example.app", name), ...extra },
      headers,
    );

  const createProject = async (name: string, slug: string): Promise<string> => {
    const res = await post("/api/projects", { name, slug }, admin);
    expect(res.status).toBe(201);
    const { id } = await res.json();
    return id;
  };

  const createRobot = async (role: "developer" | "maintainer") => {
    const res = await post(
      "/api/robot-accounts",
      {
        name: `records-${role}`,
        projectId: projectAId,
        role,
        publicKey: `age1e2efixturerecords${role}`,
        fingerprint: `SHA256:e2e-fixture-records-${role}`,
      },
      admin,
    );
    expect(res.status).toBe(201);
    const { bearerSecret } = await res.json();
    return { authorization: `Bearer ${bearerSecret}` };
  };

  beforeAll(async () => {
    const signup = await post("/api/auth/sign-up/email", {
      name: "Records User",
      email: "credential-records-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(signup.status).toBe(200);
    const orgRes = await post(
      "/api/auth/organization/create",
      { name: "Records Org", slug: "records-org" },
      { cookie: parseCookies(signup) },
    );
    expect(orgRes.status).toBe(200);
    const { id: organizationId } = await orgRes.json();
    const activeRes = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: parseCookies(orgRes) || parseCookies(signup) },
    );
    expect(activeRes.status).toBe(200);
    admin = { cookie: parseCookies(activeRes) || parseCookies(orgRes) || parseCookies(signup) };

    projectAId = await createProject("Records A", "records-a");
    projectBId = await createProject("Records B", "records-b");
    developer = await createRobot("developer");
    maintainer = await createRobot("maintainer");
  });

  it("keeps a protected profile from being replaced by a developer's upload", async () => {
    const original = await uploadProfile(admin, "Original", { projectId: projectAId });
    expect(original.status).toBe(201);
    const { id: profileId } = await original.json();

    const replaced = await uploadProfile(developer, "Replaced while unprotected");
    expect(replaced.status).toBe(201);

    const protectRes = await put(
      `/api/apple/provisioning-profiles/${profileId}/protection`,
      {},
      admin,
    );
    expect(protectRes.status).toBe(200);

    const denied = await uploadProfile(developer, "Developer copy");
    expect(denied.status).toBe(403);
    const kept = await get(`/api/apple/provisioning-profiles/${profileId}/download`, admin);
    expect(kept.status).toBe(200);
    await expect(kept.json()).resolves.toMatchObject({ profileName: "Replaced while unprotected" });

    const allowed = await uploadProfile(maintainer, "Maintainer copy");
    expect(allowed.status).toBe(201);
    await expect(allowed.json()).resolves.toMatchObject({ id: profileId, protected: true });
  });

  it("answers 404 when an uploaded profile names a certificate the org does not have", async () => {
    const res = await uploadProfile(admin, "Dangling", {
      appleDistributionCertificateId: "00000000-0000-0000-0000-000000000000",
    });
    expect(res.status).toBe(404);
  });

  it("names bound projects, but only the ones the caller may read", async () => {
    const uploaded = await post(
      "/api/android/upload-keystores",
      {
        ...credentialEnvelope(),
        keyAlias: "upload",
        validUntil: "2036-01-01T00:00:00Z",
        projectId: projectAId,
      },
      admin,
    );
    expect(uploaded.status).toBe(201);
    const keystore = await uploaded.json();
    expect(keystore.boundProjects).toStrictEqual([{ id: projectAId, name: "Records A" }]);

    const bindRes = await put(
      `/api/projects/${projectBId}/credential-bindings/androidUploadKeystore/${keystore.id}`,
      {},
      admin,
    );
    expect(bindRes.status).toBe(201);

    const listAs = async (headers: Record<string, string>) => {
      const res = await get("/api/android/upload-keystores", headers);
      expect(res.status).toBe(200);
      const { items } = await res.json();
      return items[0];
    };
    await expect(listAs(admin)).resolves.toMatchObject({
      boundProjectIds: [projectAId, projectBId],
      boundProjects: [
        { id: projectAId, name: "Records A" },
        { id: projectBId, name: "Records B" },
      ],
    });
    await expect(listAs(developer)).resolves.toMatchObject({
      boundProjectIds: [projectAId, projectBId],
      boundProjects: [{ id: projectAId, name: "Records A" }],
    });
  });

  it("gives a team-scoped ASC key its team's bound projects", async () => {
    const uploaded = await post(
      "/api/apple/asc-api-keys",
      {
        ...credentialEnvelope(),
        name: "Team key",
        keyId: "RECORDKEY1",
        issuerId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        appleTeamIdentifier: TEAM,
      },
      admin,
    );
    expect(uploaded.status).toBe(201);

    const res = await get("/api/apple/asc-api-keys", developer);
    const { items } = await res.json();
    expect(items).toHaveLength(1);
    expect(items[0].boundProjects).toStrictEqual([{ id: projectAId, name: "Records A" }]);
  });
});
