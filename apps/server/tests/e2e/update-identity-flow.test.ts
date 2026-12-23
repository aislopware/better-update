import { buildManifest, buildRollbackDirectiveBody } from "@better-update/expo-protocol";
import { env } from "cloudflare:workers";

import {
  signTestManifestBody,
  TEST_CODE_SIGNING_CERTIFICATE_PEM,
} from "../helpers/code-signing-fixture";
import { seedAssetObject, setupE2EWorker } from "../helpers/e2e-worker-pool";
import { testAsset } from "../helpers/test-asset";

// Which row a publish becomes, on which branch, and in which order: the parts
// that decide whether a device can download an update at all.
const { get, parseCookies, patch, post, postNoBody } = setupE2EWorker();

const SERVER_URL = "https://updates.example.com";
const RUNTIME = "1.0.0";
const LAUNCH_KEY = "bundles/ios.js";
const launchContent = "console.log('identity bundle')";
const launchAsset = testAsset(launchContent);
const assets = [
  {
    hash: launchAsset.hash,
    key: LAUNCH_KEY,
    isLaunch: true,
    contentChecksum: launchAsset.contentChecksum,
  },
];

const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const signedManifest = (params: {
  readonly id: string;
  readonly projectId: string;
  readonly createdAt?: string;
}) => {
  const manifestBody = JSON.stringify(
    buildManifest({
      update: {
        id: params.id,
        createdAt: params.createdAt ?? new Date().toISOString(),
        runtimeVersion: RUNTIME,
        metadata: {},
        extra: {},
      },
      assets: [{ ...launchAsset, key: LAUNCH_KEY, isLaunch: true }],
      assetBaseUrl: "https://assets.example.com",
      serverBaseUrl: SERVER_URL,
      projectId: params.projectId,
    }),
  );
  return {
    manifestBody,
    signature: signTestManifestBody(manifestBody),
    certificateChain: TEST_CODE_SIGNING_CERTIFICATE_PEM,
  };
};

describe("update identity, order and destination", () => {
  let auth: { cookie: string };
  let projectId: string;
  let otherProjectId: string;

  const createProject = async (slug: string): Promise<string> => {
    const response = await post("/api/projects", { name: slug, slug }, auth);
    expect(response.status).toBe(201);
    const { id } = await response.json<{ id: string }>();
    return id;
  };

  beforeAll(async () => {
    const signUp = await post("/api/auth/sign-up/email", {
      name: "Identity E2E",
      email: "update-identity-e2e@example.com",
      password: "SecureP@ss123",
    });
    auth = { cookie: parseCookies(signUp) };
    const org = await post(
      "/api/auth/organization/create",
      { name: "Identity Org", slug: "identity-org" },
      auth,
    );
    auth = { cookie: parseCookies(org) || auth.cookie };
    const { id: organizationId } = await org.json<{ id: string }>();
    const active = await post("/api/auth/organization/set-active", { organizationId }, auth);
    auth = { cookie: parseCookies(active) || auth.cookie };
    projectId = await createProject("identity-app");
    otherProjectId = await createProject("identity-other");

    const register = await post("/api/assets/upload", { projectId, assets: [launchAsset] }, auth);
    expect(register.status).toBe(201);
    await seedAssetObject({
      hash: launchAsset.hash,
      content: launchContent,
      contentType: launchAsset.contentType,
    });
    const finalize = await postNoBody(`/api/assets/${launchAsset.hash}/finalize`, auth);
    expect(finalize.status).toBe(200);
  });

  const publish = async (branch: string, body: Record<string, unknown> = {}) =>
    post(
      "/api/updates",
      {
        projectId,
        branch,
        runtimeVersion: RUNTIME,
        platform: "ios",
        message: "Identity publish",
        groupId: crypto.randomUUID(),
        metadata: {},
        assets,
        ...body,
      },
      auth,
    );

  const published = async (branch: string, body?: Record<string, unknown>) => {
    const response = await publish(branch, body);
    expect(response.status).toBe(201);
    return response.json<{ id: string; branchId: string; createdAt: string }>();
  };

  const rollback = async (branch: string, commitTime: string) =>
    published(branch, {
      assets: [],
      isRollback: true,
      directiveBody: buildRollbackDirectiveBody(commitTime),
    });

  const servedTo = async (channel: string) => {
    const response = await get(`/manifest/${projectId}`, {
      "expo-protocol-version": "1",
      "expo-platform": "ios",
      "expo-runtime-version": RUNTIME,
      "expo-channel-name": channel,
      accept: "multipart/mixed",
    });
    expect(response.status).toBe(200);
    return response.text();
  };

  const bundleOf = async (project: string, updateId: string) =>
    get(`/manifest/${project}/bundle/${updateId}/${launchAsset.hash}`, {
      "expo-platform": "ios",
      "expo-runtime-version": RUNTIME,
    });

  const branchIdOf = async (name: string) => {
    const response = await get(`/api/branches?projectId=${projectId}&limit=100`, auth);
    const { items } = await response.json<{ items: { id: string; name: string }[] }>();
    return items.find((branch) => branch.name === name)?.id;
  };

  describe("signed manifests", () => {
    it.each([
      ["without a request id, as released CLIs send pre-signed files", false],
      ["with the same request id", true],
    ])("stores the manifest's id %s, so its bundle URL works", async (_label, sendsId) => {
      const id = crypto.randomUUID();
      const update = await published(`signed-${String(sendsId)}`, {
        ...signedManifest({ id, projectId }),
        ...(sendsId ? { id } : {}),
      });
      expect(update.id).toBe(id);

      const bundle = await bundleOf(projectId, id);
      expect(bundle.status).toBe(200);
      await expect(bundle.text()).resolves.toBe(launchContent);
      // Another project's URL must not serve it.
      const foreign = await bundleOf(otherProjectId, id);
      expect(foreign.status).toBe(404);
    });

    it("refuses a request id that differs from the manifest's", async () => {
      const response = await publish("signed-differs", {
        ...signedManifest({ id: crypto.randomUUID(), projectId }),
        id: crypto.randomUUID(),
      });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        message: expect.stringContaining("must equal manifestBody.id"),
      });
    });

    it("answers a second publish of one manifest with 409 and the way forward", async () => {
      const id = crypto.randomUUID();
      const signed = signedManifest({ id, projectId });
      await published("signed-staging", signed);

      const retry = await publish("signed-staging", signed);
      expect(retry.status).toBe(409);
      await expect(retry.json()).resolves.toMatchObject({
        message: expect.stringContaining(`Update ${id} is already live on branch signed-staging`),
      });
      const elsewhere = await publish("signed-production", signed);
      expect(elsewhere.status).toBe(409);
      await expect(elsewhere.json()).resolves.toMatchObject({
        message: expect.stringContaining("--private-key-path <pem>"),
      });
    });

    it("promotes from one channel to another with a manifest signed again", async () => {
      const sourceId = crypto.randomUUID();
      const source = signedManifest({ id: sourceId, projectId });
      await published("promote-staging", source);
      await published("promote-production", signedManifest({ id: crypto.randomUUID(), projectId }));
      const promote = async (signed: ReturnType<typeof signedManifest>) =>
        post(
          "/api/updates/republish",
          {
            sourceUpdateId: sourceId,
            destinationChannel: "promote-production",
            signedUpdates: [{ sourceUpdateId: sourceId, ...signed }],
          },
          auth,
        );

      const unchanged = await promote(source);
      expect(unchanged.status).toBe(409);
      await expect(unchanged.json()).resolves.toMatchObject({
        message: expect.stringContaining("already exists on branch promote-staging"),
      });

      const wrongUrl = await promote(
        signedManifest({ id: crypto.randomUUID(), projectId: otherProjectId }),
      );
      expect(wrongUrl.status).toBe(400);

      const newId = crypto.randomUUID();
      const signed = signedManifest({ id: newId, projectId, createdAt: minutesFromNow(1) });
      const promoted = await promote(signed);
      expect(promoted.status).toBe(200);
      await expect(promoted.json()).resolves.toMatchObject({ updates: [{ id: newId }] });
      await expect(servedTo("promote-production")).resolves.toContain(signed.manifestBody);
      const bundle = await bundleOf(projectId, newId);
      expect(bundle.status).toBe(200);
    });
  });

  describe("order", () => {
    it("serves an unsigned fix published after a rollback from a fast clock", async () => {
      await published("fast-clock");
      const commitTime = minutesFromNow(30);
      await rollback("fast-clock", commitTime);

      const fix = await published("fast-clock");
      expect(Date.parse(fix.createdAt)).toBe(Date.parse(commitTime) + 1);
      await expect(servedTo("fast-clock")).resolves.toContain(fix.id);
    });

    it("rolls that fix back at once, without a directive from the caller", async () => {
      const bad = await published("fast-clock");
      const undo = await published("fast-clock", { assets: [], isRollback: true });
      expect(Date.parse(undo.createdAt)).toBe(Date.parse(bad.createdAt) + 1);
      await expect(servedTo("fast-clock")).resolves.toContain(
        buildRollbackDirectiveBody(undo.createdAt),
      );
    });

    it("refuses a rollback dated far ahead", async () => {
      const response = await publish("fast-clock", {
        assets: [],
        isRollback: true,
        directiveBody: buildRollbackDirectiveBody(minutesFromNow(3 * 24 * 60)),
      });
      expect(response.status).toBe(409);
    });
  });

  describe("republish", () => {
    const republish = async (body: Record<string, unknown>) =>
      post("/api/updates/republish", body, auth);

    it("starts a copy at the requested rollout", async () => {
      const source = await published("rollout-source");
      await published("rollout-target");
      const response = await republish({
        sourceUpdateId: source.id,
        destinationChannel: "rollout-target",
        rolloutPercentage: 10,
      });
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        updates: [{ rolloutPercentage: 10 }],
      });
    });

    it("refuses an embedded baseline", async () => {
      const baselineId = crypto.randomUUID();
      const baseline = await published("rollout-source", { id: baselineId, isEmbedded: true });
      const response = await republish({
        sourceUpdateId: baseline.id,
        destinationChannel: "rollout-target",
      });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        message: expect.stringContaining("Cannot republish an embedded baseline"),
      });
    });
  });

  describe("publishing to a branch id", () => {
    it("reaches a renamed branch and creates nothing under the old name", async () => {
      const { branchId } = await published("old-name");
      const renamed = await patch(`/api/branches/${branchId}`, { name: "new-name" }, auth);
      expect(renamed.status).toBe(200);

      const update = await published("old-name", {
        branchId,
        assets: [],
        isRollback: true,
        directiveBody: buildRollbackDirectiveBody(minutesFromNow(1)),
      });
      expect(update.branchId).toBe(branchId);
      await expect(branchIdOf("old-name")).resolves.toBeUndefined();
      await expect(servedTo("old-name")).resolves.toContain("rollBackToEmbedded");
    });

    it("answers 404 for a branch of another project", async () => {
      const { branchId } = await published("mine");
      const response = await publish("mine", { projectId: otherProjectId, branchId });
      expect(response.status).toBe(404);
    });

    it("checks the channel that serves the branch, not the branch name", async () => {
      const { branchId } = await published("next");
      await env.DB.prepare(
        `UPDATE "channels" SET "branch_id" = ? WHERE "project_id" = ? AND "name" IN ('production', 'next')`,
      )
        .bind(branchId, projectId)
        .run();
      const robot = await post(
        "/api/robot-accounts",
        {
          name: "identity-developer",
          projectId,
          role: "developer",
          publicKey: "age1e2efixtureidentityrobot",
          fingerprint: "SHA256:e2e-fixture-identity-robot",
        },
        auth,
      );
      expect(robot.status).toBe(201);
      const { bearerSecret } = await robot.json<{ bearerSecret: string }>();
      const response = await post(
        "/api/updates",
        {
          projectId,
          branch: "next",
          branchId,
          runtimeVersion: RUNTIME,
          platform: "ios",
          message: "developer rollback",
          groupId: crypto.randomUUID(),
          metadata: {},
          assets: [],
          isRollback: true,
          directiveBody: buildRollbackDirectiveBody(minutesFromNow(1)),
        },
        { authorization: `Bearer ${bearerSecret}` },
      );
      expect(response.status).toBe(403);
    });
  });
});
