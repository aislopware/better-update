import { createHash } from "node:crypto";

import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, parseCookies, post } = setupE2EWorker(".wrangler/state/e2e-submission");

const BUNDLE = "com.example.submit";
const ANDROID_PKG = "com.example.submit";

// Submissions are a success-only ledger: a row is created by the CLI only after a
// client-side upload succeeds. There is no status lifecycle to patch or cancel.
describe("Submission flow", () => {
  let cookies: string;
  let projectId: string;
  let iosSubmissionId: string;

  it("signs up + creates project", async () => {
    const signup = await post("/api/auth/sign-up/email", {
      name: "Submit User",
      email: "submit-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(signup.status).toBe(200);
    cookies = parseCookies(signup);

    const orgRes = await post(
      "/api/auth/organization/create",
      { name: "Submit Org", slug: "submit-org" },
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
      { name: "Submit Proj", slug: "submit-proj" },
      { cookie: cookies },
    );
    expect(projRes.status).toBe(201);
    ({ id: projectId } = await projRes.json());
  });

  it("records an iOS submission from URL archive source", async () => {
    const res = await post(
      `/api/projects/${projectId}/submissions`,
      {
        platform: "ios",
        profileName: "production",
        archiveSource: "url",
        archiveUrl: "https://example.com/build.ipa",
        iosConfig: {
          bundleIdentifier: BUNDLE,
          sku: "EXAMPLE-001",
          language: "en-US",
        },
      },
      { cookie: cookies },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.platform).toBe("ios");
    expect(body.profileName).toBe("production");
    expect(body.archiveSource).toBe("url");
    expect(body.status).toBeUndefined();
    expect(body.iosConfig?.bundleIdentifier).toBe(BUNDLE);
    iosSubmissionId = body.id;
  });

  it("rejects iOS submission with missing iosConfig", async () => {
    const res = await post(
      `/api/projects/${projectId}/submissions`,
      {
        platform: "ios",
        archiveSource: "url",
        archiveUrl: "https://example.com/build.ipa",
      },
      { cookie: cookies },
    );
    expect(res.status).toBe(400);
  });

  it("lists submissions filtered by platform", async () => {
    const res = await get(`/api/projects/${projectId}/submissions?platform=ios`, {
      cookie: cookies,
    });
    expect(res.status).toBe(200);
    const { items } = await res.json<{ items: { id: string }[] }>();
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe(iosSubmissionId);
  });

  it("gets an iOS submission by id", async () => {
    const res = await get(`/api/submissions/${iosSubmissionId}`, { cookie: cookies });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(iosSubmissionId);
    expect(body.iosConfig?.bundleIdentifier).toBe(BUNDLE);
  });

  it("records an Android submission with track + rollout", async () => {
    const res = await post(
      `/api/projects/${projectId}/submissions`,
      {
        platform: "android",
        archiveSource: "url",
        archiveUrl: "https://example.com/build.aab",
        androidConfig: {
          applicationId: ANDROID_PKG,
          track: "internal",
          releaseStatus: "draft",
          changesNotSentForReview: false,
        },
      },
      { cookie: cookies },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.platform).toBe("android");
    expect(body.androidConfig?.applicationId).toBe(ANDROID_PKG);
    expect(body.androidConfig?.track).toBe("internal");
    expect(body.androidConfig?.releaseStatus).toBe("draft");
  });

  it("deletes a submission", async () => {
    const res = await del(`/api/submissions/${iosSubmissionId}`, { cookie: cookies });
    expect(res.status).toBe(200);

    const list = await get(`/api/projects/${projectId}/submissions`, { cookie: cookies });
    const { items } = await list.json<{ items: { id: string }[] }>();
    expect(items.some((item) => item.id === iosSubmissionId)).toBe(false);
  });

  // -- Public store feed ------------------------------------------------------

  const artifactBytes = Buffer.from("e2e store build");
  const artifactSha256 = createHash("sha256").update(artifactBytes).digest("hex");

  const uploadBuild = async (fields: {
    platform: "ios" | "android";
    distribution: string;
    appVersion: string;
    buildNumber?: string;
    runtimeVersion?: string;
  }) => {
    const reserve = await post(
      "/api/builds",
      {
        projectId,
        artifactFormat: fields.platform === "ios" ? "ipa" : "aab",
        sha256: artifactSha256,
        byteSize: artifactBytes.byteLength,
        ...fields,
      },
      { cookie: cookies },
    );
    expect(reserve.status).toBe(201);
    const { id } = await reserve.json<{ id: string }>();
    const complete = await post(
      `/api/builds/${id}/complete`,
      { sha256: artifactSha256, byteSize: artifactBytes.byteLength },
      { cookie: cookies },
    );
    expect(complete.status).toBe(200);
    return id;
  };

  const submitBuild = async (platform: "ios" | "android", buildId: string) => {
    const res = await post(
      `/api/projects/${projectId}/submissions`,
      {
        platform,
        archiveSource: "build",
        buildId,
        ...(platform === "ios"
          ? { iosConfig: { bundleIdentifier: BUNDLE } }
          : { androidConfig: { applicationId: ANDROID_PKG } }),
      },
      { cookie: cookies },
    );
    expect(res.status).toBe(201);
  };

  const storeFeed = async (path: string) => {
    const res = await get(path);
    return { status: res.status, body: await res.json() };
  };

  it("serves no store build before one is submitted", async () => {
    await expect(storeFeed(`/feeds/${projectId}/ios/store.json`)).resolves.toStrictEqual({
      status: 404,
      body: { code: "NOT_FOUND", message: "Not found" },
    });

    // A store build that was never submitted is not released.
    await uploadBuild({ platform: "android", distribution: "play-store", appVersion: "0.9.0" });
    const android = await storeFeed(`/feeds/${projectId}/android/store.json`);
    expect(android.status).toBe(404);
    const unknown = await storeFeed("/feeds/00000000-0000-7000-8000-000000000000/ios/store.json");
    expect(unknown.status).toBe(404);
  });

  it("serves the newest submitted store build only", async () => {
    const released = await uploadBuild({
      platform: "ios",
      distribution: "app-store",
      appVersion: "0.5.0",
      buildNumber: "500",
      runtimeVersion: "0.5.0",
    });
    await submitBuild("ios", released);
    // Newer, but unsubmitted or not a store build: never exposed.
    await uploadBuild({ platform: "ios", distribution: "app-store", appVersion: "0.6.0" });
    await submitBuild(
      "ios",
      await uploadBuild({ platform: "ios", distribution: "ad-hoc", appVersion: "0.7.0" }),
    );

    const res = await get(`/feeds/${projectId}/ios/store.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    await expect(res.json()).resolves.toStrictEqual({
      version: "0.5.0",
      buildNumber: "500",
      runtimeVersion: "0.5.0",
    });

    await submitBuild(
      "ios",
      await uploadBuild({ platform: "ios", distribution: "app-store", appVersion: "0.8.0" }),
    );
    await expect(
      storeFeed(`/feeds/${projectId}/ios/store.json?profile=production`),
    ).resolves.toStrictEqual({
      status: 200,
      body: { version: "0.8.0", buildNumber: null, runtimeVersion: null },
    });

    await submitBuild(
      "android",
      await uploadBuild({
        platform: "android",
        distribution: "play-store",
        appVersion: "0.8.0",
        buildNumber: "80",
      }),
    );
    await expect(storeFeed(`/feeds/${projectId}/android/store.json`)).resolves.toStrictEqual({
      status: 200,
      body: { version: "0.8.0", buildNumber: "80", runtimeVersion: null },
    });
  });

  it("scopes the store feed to a valid profile and reads only", async () => {
    const staging = await storeFeed(`/feeds/${projectId}/ios/store.json?profile=staging`);
    expect(staging.status).toBe(404);
    const malformed = await storeFeed(`/feeds/${projectId}/ios/store.json?profile=%2E%2E%2Fx`);
    expect(malformed.status).toBe(400);
    const write = await post(`/feeds/${projectId}/ios/store.json`, {});
    expect(write.status).toBe(405);
  });
});
