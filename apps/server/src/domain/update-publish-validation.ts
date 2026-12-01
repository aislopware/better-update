import { manifestShapeError } from "@better-update/expo-protocol";
import { isRecord } from "@better-update/type-guards";
import { Effect } from "effect";

import { BadRequest } from "../errors";

interface AssetRefInput {
  readonly key: string;
  readonly hash: string;
  readonly isLaunch: boolean;
  readonly contentChecksum?: string | undefined;
}

interface UpdatePublishValidationInput {
  readonly runtimeVersion: string;
  readonly assets: readonly AssetRefInput[];
  readonly extra: Record<string, unknown> | undefined;
  readonly isRollback: boolean;
  readonly manifestBody: string | null;
  readonly directiveBody: string | null;
}

interface ManifestAssetRef {
  readonly key: string;
  readonly hash: string;
}

const fail = (message: string) => new BadRequest({ message });

const parseJsonBody = (
  value: string,
  field: "manifestBody" | "directiveBody",
): Effect.Effect<unknown, BadRequest> =>
  Effect.try({
    try: () => JSON.parse(value) as unknown,
    catch: () => fail(`${field} must be valid JSON`),
  });

const expectRecord = (
  value: unknown,
  message: string,
): Effect.Effect<Record<string, unknown>, BadRequest> =>
  isRecord(value) ? Effect.succeed(value) : Effect.fail(fail(message));

const readRecordField = (record: Record<string, unknown>, key: string): unknown => record[key];

const expectNonEmptyString = (value: unknown, message: string): Effect.Effect<string, BadRequest> =>
  typeof value === "string" && value.length > 0
    ? Effect.succeed(value)
    : Effect.fail(fail(message));

const parseManifestAssetRef = (
  value: unknown,
  path: string,
): Effect.Effect<ManifestAssetRef, BadRequest> =>
  Effect.gen(function* () {
    const record = yield* expectRecord(value, `${path} must be an object`);
    const key = yield* expectNonEmptyString(
      readRecordField(record, "key"),
      `${path}.key must be a non-empty string`,
    );
    const hash = yield* expectNonEmptyString(
      readRecordField(record, "hash"),
      `${path}.hash must be a non-empty string`,
    );

    return { key, hash };
  });

const normalizeJson = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(normalizeJson);
  }

  if (!isRecord(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, nestedValue]) => [key, normalizeJson(nestedValue)]),
  );
};

const valuesEqual = (left: unknown, right: unknown) =>
  JSON.stringify(normalizeJson(left)) === JSON.stringify(normalizeJson(right));

const sortedAssetRefs = (assets: readonly ManifestAssetRef[]) =>
  [...assets].toSorted((left, right) =>
    left.key === right.key
      ? left.hash.localeCompare(right.hash)
      : left.key.localeCompare(right.key),
  );

const parseManifestAssetArray = (
  value: unknown,
): Effect.Effect<readonly ManifestAssetRef[], BadRequest> =>
  Array.isArray(value)
    ? Effect.forEach(
        value,
        (asset, index) => parseManifestAssetRef(asset, `manifestBody.assets[${String(index)}]`),
        { concurrency: 1 },
      )
    : Effect.fail(fail("manifestBody.assets must be an array"));

const assertMatchingAssetRefs = (params: {
  readonly actual: readonly ManifestAssetRef[];
  readonly expected: readonly ManifestAssetRef[];
  readonly path: string;
}): Effect.Effect<void, BadRequest> => {
  const sortedActual = sortedAssetRefs(params.actual);
  const sortedExpected = sortedAssetRefs(params.expected);
  const matches =
    sortedActual.length === sortedExpected.length &&
    sortedActual.every((asset, index) => {
      const expected = sortedExpected[index];
      return asset.key === expected?.key && asset.hash === expected.hash;
    });

  return matches ? Effect.void : Effect.fail(fail(`${params.path} must match the request assets`));
};

const assertManifestExtraMatchesRequest = (params: {
  readonly manifest: Record<string, unknown>;
  readonly extra: Record<string, unknown>;
}): Effect.Effect<void, BadRequest> =>
  Effect.gen(function* () {
    const manifestExtra = yield* expectRecord(
      params.manifest["extra"],
      "manifestBody.extra must be an object when request extra is provided",
    );
    const mismatch = Object.entries(params.extra).find(
      ([key, value]) => !valuesEqual(manifestExtra[key], value),
    );

    if (mismatch) {
      return yield* fail(`manifestBody.extra.${mismatch[0]} must match the request extra payload`);
    }
  });

const assertLaunchAssetSemantics = (
  input: UpdatePublishValidationInput,
): Effect.Effect<void, BadRequest> =>
  Effect.gen(function* () {
    const launchAssets = input.assets.filter((asset) => asset.isLaunch);

    if (input.isRollback) {
      if (input.assets.length > 0) {
        return yield* fail("Rollback directives must not include assets");
      }

      if (input.manifestBody !== null) {
        return yield* fail("Rollback directives must not include manifestBody");
      }

      return;
    }

    if (input.directiveBody !== null) {
      return yield* fail("Non-rollback updates must not include directiveBody");
    }

    if (launchAssets.length !== 1) {
      return yield* fail("Non-rollback updates must include exactly one launch asset");
    }
  });

const assertManifestBodyMatchesRequest = (
  manifestBody: string,
  input: UpdatePublishValidationInput,
): Effect.Effect<void, BadRequest> =>
  Effect.gen(function* () {
    const manifest = yield* parseJsonBody(manifestBody, "manifestBody").pipe(
      Effect.flatMap((value) => expectRecord(value, "manifestBody must decode to a JSON object")),
    );
    // Stored bytes are served verbatim, and expo-updates on iOS crashes natively
    // on a missing required field: refuse them here, not on every device.
    const shapeError = manifestShapeError(manifest);
    if (shapeError !== undefined) {
      return yield* fail(`manifestBody is not a valid Expo manifest: ${shapeError}`);
    }
    const { runtimeVersion } = manifest;
    if (runtimeVersion !== input.runtimeVersion) {
      return yield* fail("manifestBody.runtimeVersion must match the request runtimeVersion");
    }

    const launchAsset = yield* parseManifestAssetRef(
      manifest["launchAsset"],
      "manifestBody.launchAsset",
    );
    const expectedLaunchAsset = input.assets.find((asset) => asset.isLaunch);
    const expectedLaunchHash =
      expectedLaunchAsset === undefined
        ? undefined
        : (expectedLaunchAsset.contentChecksum ?? expectedLaunchAsset.hash);

    if (
      expectedLaunchAsset === undefined ||
      launchAsset.key !== expectedLaunchAsset.key ||
      launchAsset.hash !== expectedLaunchHash
    ) {
      return yield* fail("manifestBody.launchAsset must match the request launch asset");
    }

    const actualAssets = yield* parseManifestAssetArray(manifest["assets"]);
    const expectedAssets = input.assets
      .filter((asset) => !asset.isLaunch)
      .map((asset) => ({ key: asset.key, hash: asset.contentChecksum ?? asset.hash }));
    yield* assertMatchingAssetRefs({
      actual: actualAssets,
      expected: expectedAssets,
      path: "manifestBody.assets",
    });

    if (input.extra !== undefined) {
      yield* assertManifestExtraMatchesRequest({ manifest, extra: input.extra });
    }
  });

const assertDirectiveBodyMatchesRequest = (
  directiveBody: string,
): Effect.Effect<void, BadRequest> =>
  Effect.gen(function* () {
    const directive = yield* parseJsonBody(directiveBody, "directiveBody").pipe(
      Effect.flatMap((value) => expectRecord(value, "directiveBody must decode to a JSON object")),
    );

    if (directive["type"] !== "rollBackToEmbedded") {
      return yield* fail('directiveBody.type must be "rollBackToEmbedded"');
    }

    const parameters = yield* expectRecord(
      directive["parameters"],
      "directiveBody.parameters must be an object",
    );
    const { commitTime } = parameters;
    if (typeof commitTime !== "string" || Number.isNaN(Date.parse(commitTime))) {
      return yield* fail("directiveBody.parameters.commitTime must be a valid ISO 8601 timestamp");
    }
  });

const MAX_RUNTIME_VERSION_LENGTH = 255;

/**
 * Why a runtime version cannot be published, or `undefined`. Runtime versions
 * come from app config policies (`1.0.0`, `exposdk:52.0.0`, `1.0.0(12)`, a
 * fingerprint hash) and are matched byte-for-byte against the device's
 * `expo-runtime-version` header, so only what no header can carry is refused:
 * control characters, surrounding whitespace, and absurd lengths.
 */
export const runtimeVersionError = (runtimeVersion: string): string | undefined => {
  if (runtimeVersion.length === 0 || runtimeVersion.length > MAX_RUNTIME_VERSION_LENGTH) {
    return `runtimeVersion must be 1-${String(MAX_RUNTIME_VERSION_LENGTH)} characters`;
  }
  if (runtimeVersion.trim() !== runtimeVersion) {
    return "runtimeVersion must not start or end with whitespace";
  }
  // eslint-disable-next-line no-control-regex -- the point is to reject control characters
  return /[\u0000-\u001F\u007F]/u.test(runtimeVersion)
    ? "runtimeVersion must not contain control characters"
    : undefined;
};

export const validateUpdatePublishInput = (
  input: UpdatePublishValidationInput,
): Effect.Effect<void, BadRequest> =>
  Effect.gen(function* () {
    const runtimeError = runtimeVersionError(input.runtimeVersion);
    if (runtimeError !== undefined) {
      return yield* fail(runtimeError);
    }
    yield* assertLaunchAssetSemantics(input);

    if (input.manifestBody !== null) {
      yield* assertManifestBodyMatchesRequest(input.manifestBody, input);
    }

    if (input.directiveBody !== null) {
      if (!input.isRollback) {
        return yield* fail("Only rollback updates may include directiveBody");
      }

      yield* assertDirectiveBodyMatchesRequest(input.directiveBody);
    }
  });
