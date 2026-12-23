import { Effect } from "effect";

import {
  launchUrlError,
  publishedUpdateId,
  runtimeVersionError,
  validateUpdatePublishInput,
} from "./update-publish-validation";

const regularAssets = [
  { hash: "launch-hash", key: "bundles/app.js", isLaunch: true },
  { hash: "asset-hash", key: "assets/logo.png", isLaunch: false },
] as const;

const matchingManifest = {
  id: "5c1f9a2e-7d3b-4e8a-9b6c-2f4d8e1a3c5b",
  createdAt: "2026-04-13T10:00:00.000Z",
  runtimeVersion: "1.0.0",
  launchAsset: {
    key: "bundles/app.js",
    hash: "launch-hash",
    contentType: "application/javascript",
    url: "https://cdn.example.com/assets/launch-hash",
  },
  assets: [
    {
      key: "assets/logo.png",
      hash: "asset-hash",
      contentType: "image/png",
      fileExtension: ".png",
      url: "https://cdn.example.com/assets/asset-hash",
    },
  ],
  metadata: {},
  extra: {
    scopeKey: "@team/app",
    eas: { projectId: "project-1" },
    expoClient: { name: "My App" },
  },
};
const matchingManifestBody = JSON.stringify(matchingManifest);

const expectBadRequest = async (effect: Effect.Effect<unknown, unknown>, message: string) => {
  const error = await Effect.runPromise(Effect.flip(effect));
  expect(error).toMatchObject({ _tag: "BadRequest", message });
};

/** `{"nested":{"nested":…}}` around an empty object. */
const nested = (levels: number): Record<string, unknown> =>
  Array.from({ length: levels }).reduce<Record<string, unknown>>(
    (inner) => ({ nested: inner }),
    {},
  );

describe(validateUpdatePublishInput, () => {
  it("accepts an unsigned regular update with one launch asset", async () => {
    await expect(
      Effect.runPromise(
        validateUpdatePublishInput({
          runtimeVersion: "1.0.0",
          assets: regularAssets,
          extra: undefined,
          isRollback: false,
          manifestBody: null,
          directiveBody: null,
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("rejects a regular update without exactly one launch asset", async () => {
    await expectBadRequest(
      validateUpdatePublishInput({
        runtimeVersion: "1.0.0",
        assets: [{ hash: "asset-hash", key: "assets/logo.png", isLaunch: false }],
        extra: undefined,
        isRollback: false,
        manifestBody: null,
        directiveBody: null,
      }),
      "Non-rollback updates must include exactly one launch asset",
    );
  });

  it("rejects rollback directives that include assets", async () => {
    await expectBadRequest(
      validateUpdatePublishInput({
        runtimeVersion: "1.0.0",
        assets: regularAssets,
        extra: undefined,
        isRollback: true,
        manifestBody: null,
        directiveBody: JSON.stringify({
          type: "rollBackToEmbedded",
          parameters: { commitTime: "2026-04-13T10:00:00.000Z" },
        }),
      }),
      "Rollback directives must not include assets",
    );
  });

  it("rejects a manifest body whose extra is nested too deeply to compare", async () => {
    const withExtra = (levels: number) =>
      validateUpdatePublishInput({
        runtimeVersion: "1.0.0",
        assets: regularAssets,
        extra: nested(levels),
        isRollback: false,
        manifestBody: JSON.stringify({ ...matchingManifest, extra: nested(levels) }),
        directiveBody: null,
      });
    await expect(Effect.runPromise(withExtra(30))).resolves.toBe(matchingManifest.id);
    await expectBadRequest(withExtra(65), "manifestBody.extra is nested too deeply");
  });

  it("accepts a signed manifest body that matches assets and extra", async () => {
    await expect(
      Effect.runPromise(
        validateUpdatePublishInput({
          runtimeVersion: "1.0.0",
          assets: regularAssets,
          extra: {
            expoClient: { name: "My App" },
            eas: { projectId: "project-1" },
          },
          isRollback: false,
          manifestBody: matchingManifestBody,
          directiveBody: null,
        }),
      ),
    ).resolves.toBe(matchingManifest.id);
  });

  it("rejects a signed manifest body with mismatched runtimeVersion", async () => {
    await expectBadRequest(
      validateUpdatePublishInput({
        runtimeVersion: "2.0.0",
        assets: regularAssets,
        extra: undefined,
        isRollback: false,
        manifestBody: matchingManifestBody,
        directiveBody: null,
      }),
      "manifestBody.runtimeVersion must match the request runtimeVersion",
    );
  });

  it("rejects a signed manifest body with mismatched extra payload", async () => {
    await expectBadRequest(
      validateUpdatePublishInput({
        runtimeVersion: "1.0.0",
        assets: regularAssets,
        extra: {
          expoClient: { name: "Different App" },
        },
        isRollback: false,
        manifestBody: matchingManifestBody,
        directiveBody: null,
      }),
      "manifestBody.extra.expoClient must match the request extra payload",
    );
  });

  it("accepts a rollback directive body with valid commitTime", async () => {
    await expect(
      Effect.runPromise(
        validateUpdatePublishInput({
          runtimeVersion: "1.0.0",
          assets: [],
          extra: undefined,
          isRollback: true,
          manifestBody: null,
          directiveBody: JSON.stringify({
            type: "rollBackToEmbedded",
            parameters: { commitTime: "2026-04-13T10:00:00.000Z" },
          }),
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("rejects a rollback directive body with invalid type", async () => {
    await expectBadRequest(
      validateUpdatePublishInput({
        runtimeVersion: "1.0.0",
        assets: [],
        extra: undefined,
        isRollback: true,
        manifestBody: null,
        directiveBody: JSON.stringify({
          type: "unsupported",
          parameters: { commitTime: "2026-04-13T10:00:00.000Z" },
        }),
      }),
      'directiveBody.type must be "rollBackToEmbedded"',
    );
  });
});

describe("refusing manifests and runtime versions a device cannot load", () => {
  const signedInput = (manifest: Record<string, unknown>, runtimeVersion = "1.0.0") => ({
    runtimeVersion,
    assets: regularAssets,
    extra: undefined,
    isRollback: false,
    manifestBody: JSON.stringify(manifest),
    directiveBody: null,
  });

  it("rejects a signed manifest body iOS would crash on (non-UUID id)", async () => {
    await expectBadRequest(
      validateUpdatePublishInput(signedInput({ ...matchingManifest, id: "update-1" })),
      "manifestBody is not a valid Expo manifest: manifest.id must be a UUID",
    );
  });

  it("rejects an upper-case manifest id, which no device request could match", async () => {
    await expectBadRequest(
      validateUpdatePublishInput(
        signedInput({ ...matchingManifest, id: matchingManifest.id.toUpperCase() }),
      ),
      "manifestBody.id must be a lower-case UUID: it becomes the update's id. Render and sign the manifest again.",
    );
  });

  it.each(["2026-04-13T10:00:00Z", "2026-04-13T17:00:00.000+07:00", "May 10 2026"])(
    "rejects the timestamp %s, which sorts wrongly and which devices cannot parse",
    async (timestamp) => {
      await expectBadRequest(
        validateUpdatePublishInput(signedInput({ ...matchingManifest, createdAt: timestamp })),
        "manifestBody is not a valid Expo manifest: manifest.createdAt must be a UTC timestamp with milliseconds, such as 2026-01-01T00:00:00.000Z",
      );
      await expectBadRequest(
        validateUpdatePublishInput({
          runtimeVersion: "1.0.0",
          assets: [],
          extra: undefined,
          isRollback: true,
          manifestBody: null,
          directiveBody: JSON.stringify({
            type: "rollBackToEmbedded",
            parameters: { commitTime: timestamp },
          }),
        }),
        "directiveBody.parameters.commitTime must be a UTC timestamp with milliseconds, such as 2026-01-01T00:00:00.000Z. The expo-updates client cannot parse other forms.",
      );
    },
  );

  it("rejects a signed manifest body whose asset lacks a fileExtension", async () => {
    const [asset] = matchingManifest.assets;
    await expectBadRequest(
      validateUpdatePublishInput(
        signedInput({ ...matchingManifest, assets: [{ ...asset, fileExtension: undefined }] }),
      ),
      "manifestBody is not a valid Expo manifest: manifest.assets[0].fileExtension must be a string",
    );
  });

  it("rejects a runtime version no request header can match", async () => {
    await expectBadRequest(
      validateUpdatePublishInput({ ...signedInput(matchingManifest), runtimeVersion: "1.0.0\n" }),
      "runtimeVersion must not start or end with whitespace",
    );
  });
});

describe(runtimeVersionError, () => {
  it.each(["1.0.0", "exposdk:52.0.0", "1.0.0(12)", "a1b2c3d4e5f6", "5.1.9-hotfix+2"])(
    "accepts the runtime version %s",
    (runtimeVersion) => {
      expect(runtimeVersionError(runtimeVersion)).toBeUndefined();
    },
  );

  it.each([
    ["", "runtimeVersion must be 1-255 characters"],
    ["x".repeat(256), "runtimeVersion must be 1-255 characters"],
    [" 1.0.0", "runtimeVersion must not start or end with whitespace"],
    ["1.0\u00000", "runtimeVersion must not contain control characters"],
  ])("rejects %j", (runtimeVersion, message) => {
    expect(runtimeVersionError(runtimeVersion)).toBe(message);
  });
});

describe(publishedUpdateId, () => {
  const resolve = async (params: Parameters<typeof publishedUpdateId>[0]) =>
    Effect.runPromise(publishedUpdateId(params));

  it("takes the id of a manifest body, with or without a request id", async () => {
    const manifestId = matchingManifest.id;
    await expect(resolve({ requestId: undefined, manifestId, isEmbedded: false })).resolves.toBe(
      manifestId,
    );
    await expect(resolve({ requestId: manifestId, manifestId, isEmbedded: false })).resolves.toBe(
      manifestId,
    );
  });

  it("refuses a request id that differs from the manifest's", async () => {
    await expectBadRequest(
      publishedUpdateId({
        requestId: "other-id",
        manifestId: matchingManifest.id,
        isEmbedded: false,
      }),
      `The request id (other-id) must equal manifestBody.id (${matchingManifest.id}), or be omitted`,
    );
  });

  it("keeps the request id of unsigned updates and embedded baselines", async () => {
    await expect(
      resolve({ requestId: undefined, manifestId: undefined, isEmbedded: false }),
    ).resolves.toBeUndefined();
    await expect(
      resolve({ requestId: "pinned", manifestId: matchingManifest.id, isEmbedded: true }),
    ).resolves.toBe("pinned");
  });
});

describe(launchUrlError, () => {
  const updateId = matchingManifest.id;
  const check = (url: unknown) =>
    launchUrlError({
      manifestBody: JSON.stringify({ launchAsset: { url } }),
      projectId: "project-1",
      updateId,
    });

  it("accepts the bundle route of the project and the manifest id, on any origin", () => {
    expect(
      check(`https://updates.example.com/manifest/project-1/bundle/${updateId}/hash`),
    ).toBeUndefined();
  });

  it.each([
    ["a CDN asset URL", "https://assets.example.com/assets/hash"],
    ["another project", `https://updates.example.com/manifest/project-2/bundle/${updateId}/hash`],
    ["another update id", "https://updates.example.com/manifest/project-1/bundle/other/hash"],
    ["a value that is no string", 1],
  ])("rejects %s", (_label, url) => {
    expect(check(url)).toContain(`/manifest/project-1/bundle/${updateId}/`);
  });
});
