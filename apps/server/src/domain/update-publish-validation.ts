import { JsonRecord } from "@better-update/api";
import {
  isCanonicalTimestamp,
  launchBundleUrl,
  manifestShapeError,
} from "@better-update/expo-protocol";
import { safeJsonParse } from "@better-update/safe-json";
import { isRecord } from "@better-update/type-guards";
import { Effect, Schema } from "effect";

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

const isJsonRecord = Schema.is(JsonRecord);

const assertManifestExtraMatchesRequest = (params: {
  readonly manifest: Record<string, unknown>;
  readonly extra: Record<string, unknown>;
}): Effect.Effect<void, BadRequest> =>
  Effect.gen(function* () {
    const manifestExtra = yield* expectRecord(
      params.manifest["extra"],
      "manifestBody.extra must be an object when request extra is provided",
    );
    // The request's own `extra` passed the same check in its schema.
    if (!isJsonRecord(manifestExtra)) {
      return yield* fail("manifestBody.extra is nested too deeply");
    }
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

// Devices send ids in lower case and patch keys are lower-cased, while the row id
// is compared exactly: an upper-case id could never match its own update.
const LOWERCASE_UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;

const assertManifestBodyMatchesRequest = (
  manifestBody: string,
  input: UpdatePublishValidationInput,
): Effect.Effect<string, BadRequest> =>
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
    const { id, runtimeVersion } = manifest;
    if (typeof id !== "string" || !LOWERCASE_UUID.test(id)) {
      return yield* fail(
        "manifestBody.id must be a lower-case UUID: it becomes the update's id. Render and sign the manifest again.",
      );
    }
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
    return id;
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
    if (!isCanonicalTimestamp(commitTime)) {
      return yield* fail(
        "directiveBody.parameters.commitTime must be a UTC timestamp with milliseconds, such as 2026-01-01T00:00:00.000Z. The expo-updates client cannot parse other forms.",
      );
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

/**
 * Check a publish against what devices can load. Succeeds with the id inside the
 * manifest body, which must become the row id (see `publishedUpdateId`), or
 * `undefined` when there is no manifest body.
 */
export const validateUpdatePublishInput = (
  input: UpdatePublishValidationInput,
): Effect.Effect<string | undefined, BadRequest> =>
  Effect.gen(function* () {
    const runtimeError = runtimeVersionError(input.runtimeVersion);
    if (runtimeError !== undefined) {
      return yield* fail(runtimeError);
    }
    yield* assertLaunchAssetSemantics(input);

    const manifestId =
      input.manifestBody === null
        ? undefined
        : yield* assertManifestBodyMatchesRequest(input.manifestBody, input);

    if (input.directiveBody !== null) {
      if (!input.isRollback) {
        return yield* fail("Only rollback updates may include directiveBody");
      }

      yield* assertDirectiveBodyMatchesRequest(input.directiveBody);
    }
    return manifestId;
  });

/**
 * The id a create stores its row under, or `undefined` to generate one.
 *
 * A manifest body is served byte for byte, so its own id is the one devices
 * report as running or failed and the one in its bundle URL: any other row id
 * makes the update undownloadable. A request without an id is normal (older CLIs
 * omit it for pre-signed files). An embedded baseline is never served and keeps
 * its pinned id.
 */
export const publishedUpdateId = (params: {
  readonly requestId: string | undefined;
  readonly manifestId: string | undefined;
  readonly isEmbedded: boolean;
}): Effect.Effect<string | undefined, BadRequest> => {
  const { requestId, manifestId } = params;
  if (params.isEmbedded || manifestId === undefined) {
    return Effect.succeed(requestId);
  }
  return requestId === undefined || requestId === manifestId
    ? Effect.succeed(manifestId)
    : Effect.fail(
        fail(
          `The request id (${requestId}) must equal manifestBody.id (${manifestId}), or be omitted`,
        ),
      );
};

/**
 * Why a signed manifest's launch URL cannot serve this update, or `undefined`.
 * Only the path is checked: the origin is the server's own public URL, which a
 * proxy or custom domain may change.
 */
export const launchUrlError = (params: {
  readonly manifestBody: string;
  readonly projectId: string;
  readonly updateId: string;
}): string | undefined => {
  const manifest = safeJsonParse(params.manifestBody);
  const launchAsset = isRecord(manifest) ? manifest["launchAsset"] : undefined;
  const url = isRecord(launchAsset) ? launchAsset["url"] : undefined;
  const path = launchBundleUrl({
    serverBaseUrl: "",
    projectId: params.projectId,
    updateId: params.updateId,
    hash: "",
  });
  return typeof url === "string" && url.includes(path)
    ? undefined
    : `manifestBody.launchAsset.url must point at this project and at the manifest's own id (…${path}<hash>)`;
};
