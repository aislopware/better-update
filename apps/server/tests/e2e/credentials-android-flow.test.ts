import { credentialEnvelope } from "../helpers/credential-envelope";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, parseCookies, post, put } = setupE2EWorker();

interface BuildCredsItem {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

describe("Credentials Android flow", () => {
  let cookies: string;
  let projectId: string;
  let appIdentifierId: string;
  let keystoreId: string;
  let saSubmissionsId: string;
  let saFcmId: string;
  let defaultCredsId: string;
  let secondCredsId: string;

  it("signs up, creates org + project", async () => {
    const signup = await post("/api/auth/sign-up/email", {
      name: "Android Cred User",
      email: "android-cred-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(signup.status).toBe(200);
    cookies = parseCookies(signup);

    const orgRes = await post(
      "/api/auth/organization/create",
      { name: "Android Cred Org", slug: "android-cred-org" },
      { cookie: cookies },
    );
    expect(orgRes.status).toBe(200);
    const { id: organizationId } = await orgRes.json();
    cookies = parseCookies(orgRes) || cookies;

    const activeRes = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookies },
    );
    expect(activeRes.status).toBe(200);
    cookies = parseCookies(activeRes) || cookies;

    const projRes = await post(
      "/api/projects",
      { name: "Android Proj", slug: "android-proj" },
      { cookie: cookies },
    );
    expect(projRes.status).toBe(201);
    ({ id: projectId } = await projRes.json());
  });

  it("creates an Android application identifier with an auto-default credential group", async () => {
    const res = await post(
      `/api/projects/${projectId}/android-application-identifiers`,
      { packageName: "com.acme.app" },
      { cookie: cookies },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.packageName).toBe("com.acme.app");
    appIdentifierId = body.id;

    const listRes = await get(
      `/api/android-application-identifiers/${appIdentifierId}/build-credentials`,
      { cookie: cookies },
    );
    const { items } = await listRes.json<{ items: BuildCredsItem[] }>();
    expect(items).toHaveLength(1);
    expect(items[0]?.isDefault).toBe(true);
    expect(items[0]?.name).toBe("Default");
  });

  it("returns 409 (not 500) when creating a duplicate 'Default' group", async () => {
    // The seeded "Default" group makes (app identifier, name) collide. The repo
    // must surface this as a typed Conflict, not let the D1 UNIQUE rejection
    // become an opaque 500. The CLI used to blindly POST a second "Default".
    const res = await post(
      `/api/android-application-identifiers/${appIdentifierId}/build-credentials`,
      { name: "Default" },
      { cookie: cookies },
    );
    expect(res.status).toBe(409);
  });

  it("rejects invalid package names", async () => {
    const res = await post(
      `/api/projects/${projectId}/android-application-identifiers`,
      { packageName: "not-valid" },
      { cookie: cookies },
    );
    expect(res.status).toBe(400);
  });

  it("uploads a JKS keystore", async () => {
    const res = await post(
      "/api/android/upload-keystores",
      {
        ...credentialEnvelope(),
        name: "acme release upload key",
        keyAlias: "upload",
        sha256Fingerprint: "00:11:22:33:44:55:66:77",
        keystoreType: "JKS",
        validUntil: "2036-01-01T00:00:00Z",
      },
      { cookie: cookies },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("acme release upload key");
    expect(body.keyAlias).toBe("upload");
    expect(body.sha256Fingerprint).toBe("00:11:22:33:44:55:66:77");
    expect(body.keystoreType).toBe("JKS");
    expect(body.validUntil).toBe("2036-01-01T00:00:00Z");
    keystoreId = body.id;
  });

  // Only the client can read the certificate out of the keystore, so an upload
  // that omits the date would leave a row nobody can ever warn about. Pre-0.72
  // CLIs are already refused by the version killswitch — this is the contract
  // saying the same thing.
  it("refuses a keystore upload with no certificate expiry", async () => {
    const res = await post(
      "/api/android/upload-keystores",
      { ...credentialEnvelope(), keyAlias: "no-expiry" },
      { cookie: cookies },
    );
    expect(res.status).toBe(400);
  });

  it("uploads two Google service account keys", async () => {
    const subRes = await post(
      "/api/google/service-account-keys",
      {
        ...credentialEnvelope(),
        clientEmail: "submissions@play-project.iam.gserviceaccount.com",
        privateKeyId: "sub-key-id",
        googleProjectId: "play-project",
        clientId: "109516608069988386879",
      },
      { cookie: cookies },
    );
    expect(subRes.status).toBe(201);
    const subBody = await subRes.json();
    expect(subBody.clientId).toBe("109516608069988386879");
    saSubmissionsId = subBody.id;

    const fcmRes = await post(
      "/api/google/service-account-keys",
      {
        ...credentialEnvelope(),
        clientEmail: "fcm@fcm-project.iam.gserviceaccount.com",
        privateKeyId: "fcm-key-id",
        googleProjectId: "fcm-project",
      },
      { cookie: cookies },
    );
    expect(fcmRes.status).toBe(201);
    ({ id: saFcmId } = await fcmRes.json());
  });

  it("binds keystore + service accounts to the auto-default group", async () => {
    const listRes = await get(
      `/api/android-application-identifiers/${appIdentifierId}/build-credentials`,
      { cookie: cookies },
    );
    const { items } = await listRes.json<{ items: BuildCredsItem[] }>();
    defaultCredsId = items[0]?.id ?? "";
    expect(defaultCredsId).not.toBe("");

    const res = await put(
      `/api/android-build-credentials/${defaultCredsId}`,
      {
        androidUploadKeystoreId: keystoreId,
        googleServiceAccountKeyForSubmissionsId: saSubmissionsId,
        googleServiceAccountKeyForFcmV1Id: saFcmId,
      },
      { cookie: cookies },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isDefault).toBe(true);
    expect(body.name).toBe("Default");
  });

  it("creates a second non-default group", async () => {
    const res = await post(
      `/api/android-application-identifiers/${appIdentifierId}/build-credentials`,
      {
        name: "Staging",
        androidUploadKeystoreId: keystoreId,
      },
      { cookie: cookies },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.isDefault).toBe(false);
    secondCredsId = body.id;

    const listRes = await get(
      `/api/android-application-identifiers/${appIdentifierId}/build-credentials`,
      { cookie: cookies },
    );
    const { items } = await listRes.json<{ items: BuildCredsItem[] }>();
    expect(items).toHaveLength(2);
    expect(items.filter((item) => item.isDefault)).toHaveLength(1);
  });

  it("promotes the second group to default and demotes the first", async () => {
    const res = await put(
      `/api/android-build-credentials/${secondCredsId}`,
      { isDefault: true },
      { cookie: cookies },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isDefault).toBe(true);

    const listRes = await get(
      `/api/android-application-identifiers/${appIdentifierId}/build-credentials`,
      { cookie: cookies },
    );
    const { items } = await listRes.json<{ items: BuildCredsItem[] }>();
    const defaults = items.filter((item) => item.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0]?.id).toBe(secondCredsId);
    const prevDefault = items.find((item) => item.id === defaultCredsId);
    expect(prevDefault?.isDefault).toBe(false);
  });

  it("answers 409 and keeps the default when a promotion takes a used name", async () => {
    const res = await put(
      `/api/android-build-credentials/${defaultCredsId}`,
      { name: "Staging", isDefault: true },
      { cookie: cookies },
    );
    expect(res.status).toBe(409);

    const listRes = await get(
      `/api/android-application-identifiers/${appIdentifierId}/build-credentials`,
      { cookie: cookies },
    );
    const { items } = await listRes.json<{ items: BuildCredsItem[] }>();
    expect(items.filter((item) => item.isDefault).map((item) => item.id)).toStrictEqual([
      secondCredsId,
    ]);
  });
});
