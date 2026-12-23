import { patchR2Key } from "@better-update/expo-protocol";
import { env } from "cloudflare:workers";

import { createOrg } from "../helpers/e2e-org";
import { seedAssetObject, setupE2EWorker } from "../helpers/e2e-worker-pool";
import { testAsset } from "../helpers/test-asset";

const { del, get, post, postNoBody } = setupE2EWorker();

const RUNTIME = "1.0.0";
const OTHER_BASELINE = "99999999-2222-4333-8444-555555555555";

// A patch is only right for the bundle it was made from. Its key names the
// baseline's id, which stays when the baseline is registered again.
describe("patches made from an embedded baseline", () => {
  let auth: { cookie: string };
  let projectId: string;

  beforeAll(async () => {
    const org = await createOrg("baseline-patches");
    auth = org.owner;
    projectId = await org.createProject("baseline-patches-app");
  });

  const publish = async (content: string, extra: Record<string, unknown> = {}) => {
    const asset = testAsset(content);
    const register = await post("/api/assets/upload", { projectId, assets: [asset] }, auth);
    expect(register.status).toBe(201);
    await seedAssetObject({ hash: asset.hash, content, contentType: asset.contentType });
    const finalized = await postNoBody(`/api/assets/${asset.hash}/finalize`, auth);
    expect(finalized.status).toBe(200);
    const created = await post(
      "/api/updates",
      {
        projectId,
        branch: "main",
        runtimeVersion: RUNTIME,
        platform: "ios",
        message: "publish",
        groupId: crypto.randomUUID(),
        metadata: {},
        assets: [
          {
            hash: asset.hash,
            key: "main.js",
            isLaunch: true,
            contentChecksum: asset.contentChecksum,
          },
        ],
        ...extra,
      },
      auth,
    );
    expect(created.status).toBe(201);
    const { id, groupId } = await created.json<{ id: string; groupId: string }>();
    return { id, groupId, hash: asset.hash };
  };

  const register = async (id: string, content: string) =>
    publish(content, { id, isEmbedded: true });

  const patchKey = (from: string, to: string) =>
    patchR2Key({
      projectId,
      runtimeVersion: RUNTIME,
      platform: "ios",
      fromUpdateId: from,
      toUpdateId: to,
    });

  const isStored = async (key: string) => {
    const object = await env.ASSETS_BUCKET.head(key);
    return object !== null;
  };

  it("go when it is registered again with another bundle", async () => {
    const baseline = "11111111-2222-4333-8444-555555555555";
    await register(baseline, "a bundle that is not in the binary");
    const update = await publish("new bundle");
    const stale = patchKey(baseline, update.id);
    const unrelated = patchKey(OTHER_BASELINE, update.id);
    await env.ASSETS_BUCKET.put(stale, "BSDIFF40 from the wrong bundle");
    await env.ASSETS_BUCKET.put(unrelated, "BSDIFF40 from another binary");

    await register(baseline, "the bundle in the binary");

    const response = await get(`/manifest/${projectId}/bundle/${update.id}/${update.hash}`, {
      "a-im": "bsdiff",
      "expo-platform": "ios",
      "expo-runtime-version": RUNTIME,
      "expo-current-update-id": baseline,
      "expo-embedded-update-id": baseline,
    });
    expect(response.headers.get("im")).toBeNull();
    await expect(response.text()).resolves.toBe("new bundle");
    await expect(isStored(stale)).resolves.toBe(false);
    await expect(isStored(unrelated)).resolves.toBe(true);
  });

  it("stay when it is registered again with the same bundle", async () => {
    const baseline = "22222222-2222-4333-8444-555555555555";
    await register(baseline, "the same bundle");
    const key = patchKey(baseline, crypto.randomUUID());
    await env.ASSETS_BUCKET.put(key, "BSDIFF40");
    await register(baseline, "the same bundle");
    await expect(isStored(key)).resolves.toBe(true);
  });

  it("go when it is deleted", async () => {
    const baseline = "33333333-2222-4333-8444-555555555555";
    const { groupId } = await register(baseline, "a deleted bundle");
    const key = patchKey(baseline, crypto.randomUUID());
    await env.ASSETS_BUCKET.put(key, "BSDIFF40");
    const deleted = await del(`/api/updates/${groupId}`, auth);
    expect(deleted.status).toBe(200);
    await expect(isStored(key)).resolves.toBe(false);
  });
});
