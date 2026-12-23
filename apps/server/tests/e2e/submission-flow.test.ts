import { createHash } from "node:crypto";

import { env } from "cloudflare:workers";

import { callWith, interleave } from "../helpers/binding-faults";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { del, get, parseCookies, post } = setupE2EWorker();

const BUNDLE = "com.example.submit";
const ANDROID_PKG = "com.example.submit";

// Submissions are a success-only ledger: a row is created by the CLI only after a
// client-side upload succeeds. There is no status lifecycle to patch or cancel.
describe("Submission flow", () => {
  let cookies: string;
  let projectId: string;
  let iosSubmissionId: string;
  let androidSubmissionId: string;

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
    expect(body.archiveUrl).toBe("https://example.com/build.ipa");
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
    androidSubmissionId = body.id;
  });

  it.each(["ios", "android"] as const)("lists only %s submissions", async (platform) => {
    const res = await get(`/api/projects/${projectId}/submissions?platform=${platform}`, {
      cookie: cookies,
    });
    expect(res.status).toBe(200);
    const { items } = await res.json<{ items: { id: string }[] }>();
    expect(items.map((item) => item.id)).toStrictEqual([
      platform === "ios" ? iosSubmissionId : androidSubmissionId,
    ]);
  });

  it("gets an iOS submission by id", async () => {
    const res = await get(`/api/submissions/${iosSubmissionId}`, { cookie: cookies });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(iosSubmissionId);
    expect(body.iosConfig?.bundleIdentifier).toBe(BUNDLE);
  });

  it("deletes a submission", async () => {
    const res = await del(`/api/submissions/${iosSubmissionId}`, { cookie: cookies });
    expect(res.status).toBe(200);

    const list = await get(`/api/projects/${projectId}/submissions`, { cookie: cookies });
    const { items } = await list.json<{ items: { id: string }[] }>();
    expect(items.some((item) => item.id === iosSubmissionId)).toBe(false);
  });

  it("keeps one row for a build version that is submitted twice at once", async () => {
    const submit = async (language: string) =>
      post(
        `/api/projects/${projectId}/submissions`,
        {
          platform: "ios",
          archiveSource: "path",
          archiveUrl: "app.ipa",
          iosConfig: { bundleIdentifier: BUNDLE, language },
          buildVersion: "77",
        },
        { cookie: cookies },
      );
    const [slower, faster] = await interleave(
      callWith('insert into "submissions"'),
      async () => submit("de-DE"),
      async () => submit("en-US"),
    );
    expect([slower.status, faster.status]).toStrictEqual([201, 201]);
    const { id } = await faster.json<{ id: string }>();
    const latest = await slower.json<{ id: string; iosConfig: { language: string } }>();
    expect(latest).toMatchObject({ id, iosConfig: { language: "de-DE" } });

    const rows = await env.DB.prepare(
      `SELECT count(*) AS "count" FROM "submissions" WHERE "project_id" = ? AND "build_version" = '77'`,
    )
      .bind(projectId)
      .first<number>("count");
    expect(rows).toBe(1);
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

  const createSubmission = async (
    targetProjectId: string,
    platform: "ios" | "android",
    buildId: string,
  ) =>
    post(
      `/api/projects/${targetProjectId}/submissions`,
      {
        platform,
        archiveSource: "build",
        buildId,
        iosConfig: { bundleIdentifier: BUNDLE },
        androidConfig: { applicationId: ANDROID_PKG },
      },
      { cookie: cookies },
    );

  it("only submits a build of the same project and platform", async () => {
    const other = await post(
      "/api/projects",
      { name: "Other Proj", slug: "other-proj" },
      { cookie: cookies },
    );
    const { id: otherProjectId } = await other.json();
    const unreleased = await uploadBuild({
      platform: "ios",
      distribution: "app-store",
      appVersion: "0.9.0",
    });

    const foreign = await createSubmission(otherProjectId, "ios", unreleased);
    expect(foreign.status).toBe(404);
    const missing = await createSubmission(otherProjectId, "ios", crypto.randomUUID());
    expect(missing.status).toBe(404);
    await expect(foreign.json()).resolves.toStrictEqual(await missing.json());
    const wrongPlatform = await createSubmission(projectId, "android", unreleased);
    expect(wrongPlatform.status).toBe(400);

    // A row stored before that check existed must not release the build either.
    const own = await createSubmission(
      projectId,
      "ios",
      await uploadBuild({ platform: "ios", distribution: "ad-hoc", appVersion: "0.9.0" }),
    );
    const { id: submissionId } = await own.json();
    await env.DB.prepare(`UPDATE "submissions" SET "project_id" = ?, "build_id" = ? WHERE "id" = ?`)
      .bind(otherProjectId, unreleased, submissionId)
      .run();
    const feed = await storeFeed(`/feeds/${projectId}/ios/store.json`);
    expect(feed.body).toMatchObject({ version: "0.8.0" });
  });

  it("scopes the store feed to a valid profile and reads only", async () => {
    const staging = await storeFeed(`/feeds/${projectId}/ios/store.json?profile=staging`);
    expect(staging.status).toBe(404);
    const malformed = await storeFeed(`/feeds/${projectId}/ios/store.json?profile=%2E%2E%2Fx`);
    expect(malformed.status).toBe(400);
    const write = await post(`/feeds/${projectId}/ios/store.json`, {});
    expect(write.status).toBe(405);
  });

  // An older CLI sends the build's install link: a download token that is dead
  // within the hour.
  it("neither stores nor returns the install link of a stored build", async () => {
    const buildId = await uploadBuild({
      platform: "ios",
      distribution: "app-store",
      appVersion: "0.4.0",
    });
    const link = "https://example.com/api/builds/build/artifact?token=secret";
    const submit = async () => {
      const res = await post(
        `/api/projects/${projectId}/submissions`,
        {
          platform: "ios",
          archiveSource: "build",
          buildId,
          buildVersion: "400",
          archiveUrl: link,
          iosConfig: { bundleIdentifier: BUNDLE },
        },
        { cookie: cookies },
      );
      expect(res.status).toBe(201);
      return res.json<{ id: string; archiveUrl: string | null }>();
    };
    const stored = async (id: string) =>
      env.DB.prepare(`SELECT "archive_url" FROM "submissions" WHERE "id" = ?`)
        .bind(id)
        .first("archive_url");

    const created = await submit();
    expect(created.archiveUrl).toBeNull();
    await expect(stored(created.id)).resolves.toBeNull();

    // A row from before the link was dropped.
    await env.DB.prepare(`UPDATE "submissions" SET "archive_url" = ? WHERE "id" = ?`)
      .bind(link, created.id)
      .run();
    const read = await get(`/api/submissions/${created.id}`, { cookie: cookies });
    await expect(read.json()).resolves.toMatchObject({ buildId, archiveUrl: null });

    // A second submit of the same build updates the row.
    await expect(submit()).resolves.toMatchObject({ id: created.id, archiveUrl: null });
    await expect(stored(created.id)).resolves.toBeNull();
  });
});
