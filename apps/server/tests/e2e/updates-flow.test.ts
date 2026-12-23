import { Effect } from "effect";

import {
  signTestManifestBody,
  TEST_CODE_SIGNING_CERTIFICATE_PEM,
} from "../helpers/code-signing-fixture";
import { seedAssetObject, setupE2EWorker } from "../helpers/e2e-worker-pool";
import { testAsset } from "../helpers/test-asset";

const { del, get, parseCookies, patch, post, postNoBody } = setupE2EWorker();

// ── Helpers ───────────────────────────────────────────────────────

const manifestGet = async (projectId: string, headers: Record<string, string>) =>
  get(`/manifest/${projectId}`, headers);

const protocolHeaders = (
  channelName: string,
  runtimeVersion: string,
  platform: "ios" | "android",
  overrides?: Record<string, string>,
) => ({
  "expo-protocol-version": "1",
  "expo-platform": platform,
  "expo-runtime-version": runtimeVersion,
  "expo-channel-name": channelName,
  accept: "multipart/mixed",
  ...overrides,
});

interface MultipartPart {
  readonly headers: Record<string, string>;
  readonly body: string;
}

const parseMultipart = (contentType: string, rawBody: string): readonly MultipartPart[] => {
  const boundaryMatch = /boundary=(?<boundary>[^\s;]+)/u.exec(contentType);
  const boundary = boundaryMatch?.groups?.["boundary"] ?? "";
  return rawBody
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => {
      const [headerSection = "", ...bodySections] = part.split("\r\n\r\n");
      const headers = Object.fromEntries(
        headerSection
          .split("\r\n")
          .filter(Boolean)
          .map((line) => {
            const idx = line.indexOf(": ");
            return [line.slice(0, idx).toLowerCase(), line.slice(idx + 2)];
          }),
      );
      return { headers, body: bodySections.join("\r\n\r\n").replace(/\r\n$/, "") };
    });
};

// ── Updates & Assets API E2E ─────────────────────────────────────

describe("Updates & Assets API flow", () => {
  let cookies: string;
  let organizationId: string;
  let projectId: string;
  let autoProjectId: string;
  let mainBranchId: string;
  let developmentBranchId: string;
  let rollbackBranchId: string;
  let productionChannelId: string;
  let updateId: string;
  let developmentUpdateId: string;
  let rollbackUpdateId: string;
  let signedUpdateId: string;
  let apiKeyValue: string;

  const firstAssetContent = "console.log('hello')";
  const secondAssetContent = "console.log('world')";
  const apiKeyAssetContent = "hello";
  const firstAsset = testAsset(firstAssetContent);
  const secondAsset = testAsset(secondAssetContent);
  const apiKeyAsset = testAsset(apiKeyAssetContent, { contentType: "text/plain", fileExt: "txt" });
  const { hash: firstAssetHash } = firstAsset;
  const { hash: secondAssetHash } = secondAsset;
  const { hash: apiKeyAssetHash } = apiKeyAsset;

  // ── Section 1: Auth bootstrap ──────────────────────────────────

  it("registers a new user", async () => {
    const response = await post("/api/auth/sign-up/email", {
      name: "Updates E2E User",
      email: "updates-e2e@example.com",
      password: "SecureP@ss123",
    });
    expect(response.status).toBe(200);
    cookies = parseCookies(response);
    expect(cookies).toMatch(/./u);
  });

  it("creates an organization", async () => {
    const response = await post(
      "/api/auth/organization/create",
      { name: "Updates Org", slug: "updates-org" },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.id).toBeDefined();
    organizationId = body.id;
    cookies = parseCookies(response) || cookies;
  });

  it("sets the organization as active", async () => {
    const response = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    cookies = parseCookies(response) || cookies;
  });

  // ── Section 2: Prerequisites ───────────────────────────────────

  it("creates a project", async () => {
    const response = await post(
      "/api/projects",
      { name: "Updates Test Project", slug: "updates-test" },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.id).toBeDefined();
    projectId = body.id;
  });

  it("creates a project for auto branch/channel creation", async () => {
    const response = await post(
      "/api/projects",
      { name: "Updates Auto Project", slug: "updates-auto" },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.id).toBeDefined();
    autoProjectId = body.id;
  });

  it("creates main branch", async () => {
    const response = await post("/api/branches", { projectId, name: "main" }, { cookie: cookies });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.id).toBeDefined();
    mainBranchId = body.id;
  });

  // The project is seeded with production/development/preview branches+channels.
  // Reuse the seeded "development" branch + "production" channel; rebind the
  // production channel to the new "main" branch for downstream tests.

  it("resolves seeded development branch + production channel", async () => {
    const branchesRes = await get(`/api/branches?projectId=${projectId}`, { cookie: cookies });
    expect(branchesRes.status).toBe(200);
    const branchesBody = await branchesRes.json();
    const development = branchesBody.items.find(
      (branch: { name: string }) => branch.name === "development",
    );
    expect(development).toBeDefined();
    developmentBranchId = development.id;

    const channelsRes = await get(`/api/channels?projectId=${projectId}`, { cookie: cookies });
    expect(channelsRes.status).toBe(200);
    const channelsBody = await channelsRes.json();
    const production = channelsBody.items.find(
      (channel: { name: string }) => channel.name === "production",
    );
    expect(production).toBeDefined();
    productionChannelId = production.id;
  });

  it("rebinds production channel to main branch", async () => {
    const response = await patch(
      `/api/channels/${productionChannelId}`,
      { branchId: mainBranchId },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    const responseBody = await response.json();
    expect(responseBody.branchId).toBe(mainBranchId);
  });

  it("creates rollback branch", async () => {
    const response = await post(
      "/api/branches",
      { projectId, name: "rollback" },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.id).toBeDefined();
    rollbackBranchId = body.id;
  });

  it("creates rollback channel linked to rollback branch", async () => {
    const response = await post(
      "/api/channels",
      { projectId, name: "rollback", branchId: rollbackBranchId },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
  });

  // ── Section 3: Asset upload flow ───────────────────────────────

  it("registers asset metadata", async () => {
    const response = await post(
      "/api/assets/upload",
      {
        projectId,
        assets: [firstAsset, secondAsset],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.uploaded).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({
          hash: firstAssetHash,
          uploadMode: "single",
          uploadUrl: expect.any(String),
          uploadHeaders: expect.any(Object),
        }),
        expect.objectContaining({
          hash: secondAssetHash,
          uploadMode: "single",
          uploadUrl: expect.any(String),
          uploadHeaders: expect.any(Object),
        }),
      ]),
    );
    expect(body.deduplicated).toHaveLength(0);
  });

  it("rejects update creation while an asset is only registered but not uploaded", async () => {
    const pendingAsset = testAsset("console.log('pending')");

    const registerResponse = await post(
      "/api/assets/upload",
      {
        projectId,
        assets: [pendingAsset],
      },
      { cookie: cookies },
    );
    expect(registerResponse.status).toBe(201);

    const publishResponse = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "main",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "Pending asset publish",
        groupId: "group-pending-asset",
        metadata: {},
        assets: [{ hash: pendingAsset.hash, key: "bundles/pending.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(publishResponse.status).toBe(409);
    await expect(publishResponse.json()).resolves.toStrictEqual(
      expect.objectContaining({
        message: expect.stringContaining("Assets not uploaded"),
      }),
    );
  });

  it("seeds and finalizes first asset binary", async () => {
    await seedAssetObject({
      hash: firstAssetHash,
      content: firstAssetContent,
      contentType: "application/javascript",
    });
    const response = await postNoBody(`/api/assets/${firstAssetHash}/finalize`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
  });

  it("seeds and finalizes second asset binary", async () => {
    await seedAssetObject({
      hash: secondAssetHash,
      content: secondAssetContent,
      contentType: "application/javascript",
    });
    const response = await postNoBody(`/api/assets/${secondAssetHash}/finalize`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
  });

  it("deduplicates already-uploaded assets", async () => {
    const response = await post(
      "/api/assets/upload",
      {
        projectId,
        assets: [firstAsset, secondAsset],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.uploaded).toHaveLength(0);
    expect(body.deduplicated).toContain(firstAssetHash);
    expect(body.deduplicated).toContain(secondAssetHash);
  });

  it("auto-creates branch and channel on first publish", async () => {
    const publishResponse = await post(
      "/api/updates",
      {
        slug: "updates-auto",
        branch: "preview-auto",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "Auto branch publish",
        groupId: "group-auto-1",
        metadata: {},
        assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(publishResponse.status).toBe(201);
    const publishBody = await publishResponse.json();
    expect(publishBody.branchId).toBeDefined();

    const branchesResponse = await get(`/api/branches?projectId=${autoProjectId}`, {
      cookie: cookies,
    });
    expect(branchesResponse.status).toBe(200);
    const branchesBody = await branchesResponse.json();
    const previewBranch = branchesBody.items.find(
      (branch: { id: string; name: string }) => branch.name === "preview-auto",
    );
    expect(previewBranch).toBeDefined();
    if (!previewBranch) {
      throw new Error("Expected auto-created branch to exist");
    }

    const channelsResponse = await get(`/api/channels?projectId=${autoProjectId}`, {
      cookie: cookies,
    });
    expect(channelsResponse.status).toBe(200);
    const channelsBody = await channelsResponse.json();
    const previewChannel = channelsBody.items.find(
      (channel: { name: string; branchId: string }) => channel.name === "preview-auto",
    );
    expect(previewChannel).toBeDefined();
    if (!previewChannel) {
      throw new Error("Expected auto-created channel to exist");
    }
    expect(previewChannel.branchId).toBe(previewBranch.id);
    expect(previewChannel.branchId).toBe(publishBody.branchId);
  });

  // Regression: the publish target used to be resolved from `slug` ALONE. Expo
  // infers slug from the app `name` when it is unset, so an app could carry a
  // slug owned by a SIBLING project in the same org and publish there — reported
  // as success, with the wrong tenant's devices then eligible for the bundle.
  // projectId is authoritative now; a conflicting slug must not move the target.
  //
  // Deliberately publishes into `autoProjectId` while naming `projectId`'s slug:
  // a leak would show up as an extra row under `projectId`, which the later
  // "lists updates for project" total also pins.
  it("publishes to projectId, not the project owning a conflicting slug", async () => {
    const publishResponse = await post(
      "/api/updates",
      {
        projectId: autoProjectId,
        // The OTHER project's slug — exactly the collision that caused the leak.
        slug: "updates-test",
        branch: "slug-conflict",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "projectId must win over slug",
        groupId: "group-slug-conflict",
        metadata: {},
        assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(publishResponse.status).toBe(201);
    const publishBody = await publishResponse.json();

    const named = async (targetProjectId: string) => {
      const response = await get(`/api/branches?projectId=${targetProjectId}`, { cookie: cookies });
      expect(response.status).toBe(200);
      const body = await response.json();
      return body.items.find((branch: { name: string }) => branch.name === "slug-conflict");
    };

    const landed = await named(autoProjectId);
    expect(landed).toBeDefined();
    expect(landed.id).toBe(publishBody.branchId);
    // And nothing at all was created under the slug's owner.
    await expect(named(projectId)).resolves.toBeUndefined();
  });

  it("rejects a publish that names neither projectId nor slug", async () => {
    const publishResponse = await post(
      "/api/updates",
      {
        branch: "no-target",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "No publish target",
        groupId: "group-no-target",
        metadata: {},
        assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(publishResponse.status).toBe(400);
    await expect(publishResponse.json()).resolves.toStrictEqual(
      expect.objectContaining({ message: expect.stringContaining("Missing publish target") }),
    );
  });

  it("rejects auto branch creation when the channel name is already linked elsewhere", async () => {
    const conflictingBranchResponse = await post(
      "/api/branches",
      { projectId: autoProjectId, name: "conflict-source" },
      { cookie: cookies },
    );
    expect(conflictingBranchResponse.status).toBe(201);
    const { id: conflictingBranchId } = await conflictingBranchResponse.json<{ id: string }>();

    const conflictingChannelResponse = await post(
      "/api/channels",
      {
        projectId: autoProjectId,
        name: "conflict-preview",
        branchId: conflictingBranchId,
      },
      { cookie: cookies },
    );
    expect(conflictingChannelResponse.status).toBe(201);

    const publishResponse = await post(
      "/api/updates",
      {
        slug: "updates-auto",
        branch: "conflict-preview",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "Should not auto-create",
        groupId: "group-auto-conflict",
        metadata: {},
        assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(publishResponse.status).toBe(409);

    const branchesResponse = await get(`/api/branches?projectId=${autoProjectId}`, {
      cookie: cookies,
    });
    expect(branchesResponse.status).toBe(200);
    const branchesBody = await branchesResponse.json();
    expect(
      branchesBody.items.some((branch: { name: string }) => branch.name === "conflict-preview"),
    ).toBe(false);
  });

  // ── Section 4: Update CRUD ─────────────────────────────────────

  it("creates an iOS update", async () => {
    const response = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "main",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "Initial release",
        groupId: "group-1",
        metadata: { buildNumber: "42" },
        assets: [
          { hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true },
          { hash: secondAssetHash, key: "assets/logo.js", isLaunch: false },
        ],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toHaveProperty("id");
    expect(body).toHaveProperty("branchId");
    expect(body).toHaveProperty("runtimeVersion");
    expect(body).toHaveProperty("platform");
    expect(body).toHaveProperty("message");
    expect(body).toHaveProperty("groupId");
    expect(body).toHaveProperty("rolloutPercentage");
    expect(body).toHaveProperty("isRollback");
    expect(body).toHaveProperty("createdAt");
    expect(body.runtimeVersion).toBe("1.0.0");
    expect(body.platform).toBe("ios");
    expect(body.message).toBe("Initial release");
    expect(body.groupId).toBe("group-1");
    expect(body.rolloutPercentage).toBe(100);
    expect(body.isRollback).toBe(false);
    updateId = body.id;
  });

  it("creates an Android update in same group", async () => {
    const response = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "main",
        runtimeVersion: "1.0.0",
        platform: "android",
        message: "Initial release",
        groupId: "group-1",
        metadata: { buildNumber: "42" },
        assets: [{ hash: firstAssetHash, key: "bundles/android.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
  });

  it("lists updates for project", async () => {
    const response = await get(`/api/updates?projectId=${projectId}`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toHaveProperty("items");
    expect(body).toHaveProperty("total");
    expect(body).toHaveProperty("page");
    expect(body).toHaveProperty("limit");
    expect(body.total).toBe(2);
    expect(body.items).toHaveLength(2);
  });

  it("lists updates filtered by branchId", async () => {
    const response = await get(`/api/updates?projectId=${projectId}&branchId=${mainBranchId}`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items).toHaveLength(2);

    const empty = await get(`/api/updates?projectId=${projectId}&branchId=${rollbackBranchId}`, {
      cookie: cookies,
    });
    await expect(empty.json()).resolves.toMatchObject({ items: [], total: 0 });
  });

  it("lists updates filtered by platform", async () => {
    const response = await get(`/api/updates?projectId=${projectId}&platform=ios`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items.every((item: { platform: string }) => item.platform === "ios")).toBe(true);
  });

  it("returns asset list for an update", async () => {
    const response = await get(`/api/updates/${updateId}/assets`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(2);
    const hashes = body
      .map((asset: { hash: string }) => asset.hash)
      .toSorted((left: string, right: string) => left.localeCompare(right));
    expect(hashes).toStrictEqual(
      [firstAssetHash, secondAssetHash].toSorted((left, right) => left.localeCompare(right)),
    );
    const launchAssets = body.filter((asset: { isLaunch: boolean }) => asset.isLaunch);
    expect(launchAssets).toHaveLength(1);
    expect(launchAssets[0].hash).toBe(firstAssetHash);
  });

  it("creates a rollback-to-embedded directive update", async () => {
    const directiveBody = JSON.stringify({
      type: "rollBackToEmbedded",
      parameters: {
        commitTime: "2026-04-14T00:00:00.000Z",
      },
    });

    const response = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "rollback",
        runtimeVersion: "9.0.0",
        platform: "ios",
        message: "Rollback to embedded",
        groupId: "group-rollback-1",
        metadata: {},
        assets: [],
        isRollback: true,
        directiveBody,
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.isRollback).toBe(true);
    expect(body.directiveBody).toBe(directiveBody);
    rollbackUpdateId = body.id as string;
  });

  it("serves the rollback directive from the manifest endpoint", async () => {
    const response = await manifestGet(projectId, protocolHeaders("rollback", "9.0.0", "ios"));
    expect(response.status).toBe(200);

    const contentType = response.headers.get("content-type");
    expect(contentType).toContain("multipart/mixed");

    const body = await response.text();
    const parts = parseMultipart(contentType ?? "", body);
    const directivePart = parts.find((part) =>
      part.headers["content-disposition"]?.includes('name="directive"'),
    );

    expect(directivePart).toBeDefined();
    expect(JSON.parse(directivePart?.body ?? "")).toStrictEqual({
      type: "rollBackToEmbedded",
      parameters: {
        commitTime: "2026-04-14T00:00:00.000Z",
      },
    });
  });

  // ── Section 5: Rollout operations ──────────────────────────────

  it("edits rollout to 50%", async () => {
    const response = await patch(
      `/api/updates/${updateId}/rollout`,
      { percentage: 50 },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rolloutPercentage).toBe(50);
  });

  it("decreases rollout to 25%", async () => {
    const response = await patch(
      `/api/updates/${updateId}/rollout`,
      { percentage: 25 },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rolloutPercentage).toBe(25);
  });

  it("completes rollout", async () => {
    const response = await post(
      `/api/updates/${updateId}/rollout/complete`,
      {},
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rolloutPercentage).toBe(100);
  });

  it("reverts rollout", async () => {
    const response = await post(`/api/updates/${updateId}/rollout/revert`, {}, { cookie: cookies });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rolloutPercentage).toBe(0);
  });

  // ── Section 6: Republish ───────────────────────────────────────

  it("creates an update on development branch", async () => {
    const response = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "development",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "Staging build",
        groupId: "group-development",
        metadata: {},
        assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    developmentUpdateId = body.id;
  });

  it("republishes to production channel", async () => {
    const response = await post(
      "/api/updates/republish",
      {
        sourceUpdateId: developmentUpdateId,
        destinationChannel: "production",
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.updates).toHaveLength(1);
    expect(body.updates[0]).toHaveProperty("id");
    expect(body.updates[0]?.branchId).toBe(mainBranchId);
  });

  it("republishes an update group to a destination branch", async () => {
    const response = await post(
      "/api/updates/republish",
      {
        sourceGroupId: "group-1",
        destinationBranchId: developmentBranchId,
        message: "Promoted release train",
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.updates).toHaveLength(2);
    const groupIds = new Set(body.updates.map((update: { groupId: string }) => update.groupId));
    expect(groupIds.size).toBe(1);
    expect(groupIds.has("group-1")).toBe(false);
    expect(
      body.updates.every(
        (update: { branchId: string; message: string }) =>
          update.branchId === developmentBranchId && update.message === "Promoted release train",
      ),
    ).toBe(true);
  });

  it("creates a signed source update", async () => {
    const manifestBody = JSON.stringify({
      // A manifest a device can load: UUID id, launchAsset.url (the server
      // refuses one that would crash expo-updates on iOS).
      id: "5a0c3c58-1d2e-4f8a-9b6c-7d8e9f0a1b2c",
      createdAt: "2026-04-14T10:00:00.000Z",
      runtimeVersion: "1.0.0",
      launchAsset: {
        key: "bundles/ios.js",
        hash: firstAsset.contentChecksum,
        url: `https://assets.example.com/assets/${firstAssetHash}`,
      },
      assets: [],
    });

    const response = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "signed-source",
        runtimeVersion: "1.0.0",
        platform: "ios",
        message: "Signed source",
        groupId: "group-signed-source",
        metadata: {},
        assets: [
          {
            hash: firstAssetHash,
            key: "bundles/ios.js",
            isLaunch: true,
            contentChecksum: firstAsset.contentChecksum,
          },
        ],
        manifestBody,
        // Publish-time verification now rejects unverifiable signatures, so sign
        // the exact manifest body with the test fixture key + cert.
        signature: signTestManifestBody(manifestBody),
        certificateChain: TEST_CODE_SIGNING_CERTIFICATE_PEM,
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const responseBody2 = await response.json();
    signedUpdateId = responseBody2.id as string;
  });

  it("rejects republishing a signed source update without replacement signed manifests", async () => {
    const response = await post(
      "/api/updates/republish",
      {
        sourceUpdateId: signedUpdateId,
        destinationChannel: "production",
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual(
      expect.objectContaining({
        message: expect.stringContaining("replacement signed manifests"),
      }),
    );
  });

  // The replacement signed manifest body — reused across the verify-gate cases
  // below so the negative tests sign/tamper the EXACT bytes the positive test
  // republishes. Its `createdAt` must be strictly newer than every update already
  // live on the destination (production → main) tuple: the server stamps DB
  // created_at = this served commitTime (publishCreatedAt invariant) and the
  // clock-skew guard rejects a republish that is not the newest, so a real CLI
  // re-stamps it to publish time. An hour from now stands in for that here (the
  // prior main/ios/1.0.0 updates are stamped at the test's wall clock).
  const replacementId = "6b1d4d69-2e3f-4a9b-8c7d-8e9f0a1b2c3d";
  let replacementManifestBody = "";

  it("rejects a republish whose replacement signature does not verify (400, no row written)", async () => {
    replacementManifestBody = JSON.stringify({
      id: replacementId,
      createdAt: new Date(Date.now() + 3_600_000).toISOString(),
      runtimeVersion: "1.0.0",
      launchAsset: {
        key: "bundles/ios.js",
        hash: firstAsset.contentChecksum,
        url: `https://updates.example.com/manifest/${projectId}/bundle/${replacementId}/${firstAssetHash}`,
      },
      assets: [],
    });
    // Sign DIFFERENT bytes than we send → the stored body would not verify.
    const response = await post(
      "/api/updates/republish",
      {
        sourceUpdateId: signedUpdateId,
        destinationChannel: "production",
        signedUpdates: [
          {
            sourceUpdateId: signedUpdateId,
            manifestBody: replacementManifestBody,
            signature: signTestManifestBody(`${replacementManifestBody} tampered`),
            certificateChain: TEST_CODE_SIGNING_CERTIFICATE_PEM,
          },
        ],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual(
      expect.objectContaining({ message: expect.stringContaining("does not verify") }),
    );
  });

  it("rejects a wrong-alg republish (ECDSA gated off) (400)", async () => {
    const validSig = signTestManifestBody(replacementManifestBody);
    const sigBase64 = /sig="(?<sig>[^"]+)"/u.exec(validSig)?.groups?.["sig"] ?? "";
    const ecdsaHeader = `sig="${sigBase64}", keyid="main", alg="ecdsa-p256-sha256"`;

    const response = await post(
      "/api/updates/republish",
      {
        sourceUpdateId: signedUpdateId,
        destinationChannel: "production",
        signedUpdates: [
          {
            sourceUpdateId: signedUpdateId,
            manifestBody: replacementManifestBody,
            signature: ecdsaHeader,
            certificateChain: TEST_CODE_SIGNING_CERTIFICATE_PEM,
          },
        ],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual(
      expect.objectContaining({ message: expect.stringContaining("rsa-v1_5-sha256") }),
    );
  });

  it("republishes a signed source update when replacement signed manifests are supplied", async () => {
    // Publish-time verification now rejects unverifiable signatures, so sign the
    // exact replacement manifest body with the test fixture key + cert.
    const replacementSignature = signTestManifestBody(replacementManifestBody);

    const response = await post(
      "/api/updates/republish",
      {
        sourceUpdateId: signedUpdateId,
        destinationChannel: "production",
        signedUpdates: [
          {
            sourceUpdateId: signedUpdateId,
            manifestBody: replacementManifestBody,
            signature: replacementSignature,
            certificateChain: TEST_CODE_SIGNING_CERTIFICATE_PEM,
          },
        ],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(200);

    const body = await response.json<{
      updates: {
        id: string;
        branchId: string;
        signature: string | null;
        certificateChain: string | null;
        manifestBody: string | null;
      }[];
    }>();
    expect(body.updates).toHaveLength(1);
    expect(body.updates[0]?.id).toBe(replacementId);
    expect(body.updates[0]?.branchId).toBe(mainBranchId);
    expect(body.updates[0]?.signature).toBe(replacementSignature);
    expect(body.updates[0]?.certificateChain).toBe(TEST_CODE_SIGNING_CERTIFICATE_PEM);
    expect(body.updates[0]?.manifestBody).toBe(replacementManifestBody);

    const manifestResponse = await manifestGet(
      projectId,
      protocolHeaders("production", "1.0.0", "ios", {
        "expo-expect-signature": 'sig, keyid="main", alg="rsa-v1_5-sha256"',
      }),
    );
    expect(manifestResponse.status).toBe(200);

    const parts = parseMultipart(
      manifestResponse.headers.get("content-type") ?? "",
      await manifestResponse.text(),
    );
    const manifestPart = parts.find((part) =>
      part.headers["content-disposition"]?.includes('name="manifest"'),
    );
    const certificatePart = parts.find((part) =>
      part.headers["content-disposition"]?.includes('name="certificate_chain"'),
    );
    expect(manifestPart?.headers["expo-signature"]).toBe(replacementSignature);
    expect(manifestPart?.body).toBe(replacementManifestBody);
    expect(certificatePart?.body).toBe(TEST_CODE_SIGNING_CERTIFICATE_PEM);
  });

  it("rejects republishing a rollback directive", async () => {
    const response = await post(
      "/api/updates/republish",
      {
        sourceUpdateId: rollbackUpdateId,
        destinationChannel: "production",
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual(
      expect.objectContaining({
        message: "Cannot republish a rollback directive",
      }),
    );
  });

  // ── Section 7: Delete group ────────────────────────────────────

  it("deletes update group-1", async () => {
    const response = await del(`/api/updates/group-1`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.deleted).toBe(2);
  });

  it("lists updates - group-1 gone", async () => {
    const response = await get(`/api/updates?projectId=${projectId}`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    // group-1 had 2 updates (ios + android); only the original group is deleted
    expect(body.items.every((update: { groupId: string }) => update.groupId !== "group-1")).toBe(
      true,
    );
  });

  // ── Section 8: API key auth ────────────────────────────────────

  it("creates a project robot account", async () => {
    const response = await post(
      "/api/robot-accounts",
      {
        name: "updates-test-robot",
        projectId,
        role: "maintainer",
        publicKey: "age1e2efixtureupdatestestrobot",
        fingerprint: "SHA256:e2e-fixture-updates-test-robot",
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.bearerSecret).toMatch(/^bu_robot_/);
    apiKeyValue = body.bearerSecret;
  });

  it("lists updates via API key", async () => {
    const response = await get(`/api/updates?projectId=${projectId}`, {
      authorization: `Bearer ${apiKeyValue}`,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toHaveProperty("items");
    expect(body).toHaveProperty("total");
    expect(body).toHaveProperty("page");
    expect(body).toHaveProperty("limit");
  });

  it("registers asset metadata via API key", async () => {
    const response = await post(
      "/api/assets/upload",
      {
        projectId,
        assets: [apiKeyAsset],
      },
      { authorization: `Bearer ${apiKeyValue}` },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.uploaded).toStrictEqual([
      expect.objectContaining({
        hash: apiKeyAssetHash,
        uploadMode: "single",
        uploadUrl: expect.any(String),
        uploadHeaders: expect.any(Object),
      }),
    ]);
  });

  it("seeds and finalizes API key asset upload", async () => {
    await seedAssetObject({
      hash: apiKeyAssetHash,
      content: apiKeyAssetContent,
      contentType: "text/plain",
    });
    const response = await postNoBody(`/api/assets/${apiKeyAssetHash}/finalize`, {
      authorization: `Bearer ${apiKeyValue}`,
    });
    expect(response.status).toBe(200);
  });

  // ── Section 9: Cross-org isolation ─────────────────────────────

  let projectIdB: string;

  it("creates org B and switches to it", async () => {
    const orgRes = await post(
      "/api/auth/organization/create",
      { name: "Org B", slug: "updates-org-b" },
      { cookie: cookies },
    );
    expect(orgRes.status).toBe(200);
    const { id: orgBId } = await orgRes.json();
    cookies = parseCookies(orgRes) || cookies;

    const activeRes = await post(
      "/api/auth/organization/set-active",
      { organizationId: orgBId },
      { cookie: cookies },
    );
    expect(activeRes.status).toBe(200);
    cookies = parseCookies(activeRes) || cookies;
  });

  it("creates a project and branch in org B", async () => {
    const projRes = await post(
      "/api/projects",
      { name: "Org B Project", slug: "orgb-updates" },
      { cookie: cookies },
    );
    expect(projRes.status).toBe(201);
    ({ id: projectIdB } = await projRes.json());

    const branchRes = await post(
      "/api/branches",
      { projectId: projectIdB, name: "b-main" },
      { cookie: cookies },
    );
    expect(branchRes.status).toBe(201);
  });

  it("org B cannot list updates for org A project (404)", async () => {
    const response = await get(`/api/updates?projectId=${projectId}`, {
      cookie: cookies,
    });
    expect(response.status).toBe(404);
  });

  it("switches back to org A - updates untouched", async () => {
    const activeRes = await post(
      "/api/auth/organization/set-active",
      { organizationId },
      { cookie: cookies },
    );
    expect(activeRes.status).toBe(200);
    cookies = parseCookies(activeRes) || cookies;

    const response = await get(`/api/updates?projectId=${projectId}`, {
      cookie: cookies,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toHaveProperty("items");
    expect(body.items.every((update: { groupId: string }) => update.groupId !== "group-1")).toBe(
      true,
    );
  });

  // ── Section 10: Same-runtime publish blocking ─────────────────

  let blockingBranchId: string;
  let blockingUpdateId: string;

  it("creates branch for publish-blocking test", async () => {
    const response = await post(
      "/api/branches",
      { projectId, name: "blocking-test" },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    blockingBranchId = body.id;
  });

  it("creates channel for publish-blocking test", async () => {
    const response = await post(
      "/api/channels",
      { projectId, name: "blocking-channel", branchId: blockingBranchId },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
  });

  it("creates update with partial rollout (50%)", async () => {
    const response = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "blocking-test",
        runtimeVersion: "2.0.0",
        platform: "ios",
        message: "Canary release",
        groupId: "group-blocking-1",
        metadata: {},
        rolloutPercentage: 50,
        assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.rolloutPercentage).toBe(50);
    blockingUpdateId = body.id;
  });

  it("rejects publish to same branch/platform/runtimeVersion during active rollout (409)", async () => {
    const response = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "blocking-test",
        runtimeVersion: "2.0.0",
        platform: "ios",
        message: "Should be blocked",
        groupId: "group-blocking-2",
        metadata: {},
        assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(409);
  });

  it("completes the active rollout", async () => {
    const response = await post(
      `/api/updates/${blockingUpdateId}/rollout/complete`,
      {},
      { cookie: cookies },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rolloutPercentage).toBe(100);
  });

  it("allows publish after rollout is completed", async () => {
    const response = await post(
      "/api/updates",
      {
        slug: "updates-test",
        branch: "blocking-test",
        runtimeVersion: "2.0.0",
        platform: "ios",
        message: "After rollout complete",
        groupId: "group-blocking-3",
        metadata: {},
        assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
      },
      { cookie: cookies },
    );
    expect(response.status).toBe(201);
  });

  it("serializes concurrent rollout publishes on the same branch", async () => {
    const branchResponse = await post(
      "/api/branches",
      { projectId, name: "concurrent-rollout" },
      { cookie: cookies },
    );
    expect(branchResponse.status).toBe(201);
    const { id: concurrentBranchId } = await branchResponse.json<{ id: string }>();

    const [first, second] = await Effect.runPromise(
      Effect.all(
        [
          Effect.promise(async () =>
            post(
              "/api/updates",
              {
                slug: "updates-test",
                branch: "concurrent-rollout",
                runtimeVersion: "3.0.0",
                platform: "ios",
                message: "Concurrent rollout A",
                groupId: "group-concurrent-a",
                metadata: {},
                rolloutPercentage: 50,
                assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
              },
              { cookie: cookies },
            ),
          ),
          Effect.promise(async () =>
            post(
              "/api/updates",
              {
                slug: "updates-test",
                branch: "concurrent-rollout",
                runtimeVersion: "3.0.0",
                platform: "ios",
                message: "Concurrent rollout B",
                groupId: "group-concurrent-b",
                metadata: {},
                rolloutPercentage: 50,
                assets: [{ hash: firstAssetHash, key: "bundles/ios.js", isLaunch: true }],
              },
              { cookie: cookies },
            ),
          ),
        ],
        { concurrency: "unbounded" },
      ),
    );

    const statuses = [first.status, second.status].toSorted((left, right) => left - right);
    expect(statuses).toStrictEqual([201, 409]);

    const updatesResponse = await get(
      `/api/updates?projectId=${projectId}&branchId=${concurrentBranchId}`,
      { cookie: cookies },
    );
    expect(updatesResponse.status).toBe(200);
    const updatesBody = await updatesResponse.json();
    const matching = updatesBody.items.filter(
      (update: { branchId: string; runtimeVersion: string; platform: string }) =>
        update.runtimeVersion === "3.0.0" && update.platform === "ios",
    );
    expect(matching).toHaveLength(1);
  });
});
