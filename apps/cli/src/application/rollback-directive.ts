import path from "node:path";

import { buildRollbackDirectiveBody, isCanonicalTimestamp } from "@better-update/expo-protocol";
import { isRecord } from "@better-update/type-guards";
import { FileSystem, Effect } from "effect";

import { UpdateRollbackError } from "../lib/exit-codes";
import { extractCodeSigningConfig } from "../lib/expo-config";
import { formatCause } from "../lib/format-error";
import { signDirectiveBody } from "../lib/manifest-signing";

import type { ExpoConfig } from "../lib/expo-config";

export interface RollbackDirectiveOptions {
  readonly commitTime: string | undefined;
  readonly directiveBodyFile: string | undefined;
  readonly signatureFile: string | undefined;
  readonly certificateChainFile: string | undefined;
  // Auto-sign path: RSA private key (PEM) that signs the rendered rollback
  // directive, reading the certificate from `updates.codeSigningCertificate` in
  // app.json (parity with `update publish --private-key-path`). Mutually
  // exclusive with the --*-file escape hatch above.
  readonly privateKeyPath: string | undefined;
}

/** A directive to send as is; an unsigned one has no signature. */
interface RollbackDirective {
  readonly directiveBody: string;
  readonly signature: string | undefined;
  readonly certificateChain: string | undefined;
}

interface SignedRollbackPayload {
  readonly directiveBody: string;
  readonly signature: string;
  readonly certificateChain: string;
}

// Both native expo-updates clients parse the directive `commitTime` with a
// STRICT fixed-format parser: Android `parseDateString` only accepts
// `yyyy-MM-dd'T'HH:mm:ss.SSS'X'` / `...'Z'` (mandatory 3 ms digits + a literal
// timezone) and THROWS otherwise, which propagates out of `UpdateDirective`
// parsing and aborts the whole update load; iOS uses `yyyy-MM-dd'T'HH:mm:ss.SSSZZZZZ`.
// `Date.parse` is far more permissive (accepts no-ms, date-only, RFC-2822,
// numeric offsets), so a value that the CLI accepts can brick the rollback
// on-device. Canonicalize the GENERATED directive's commitTime to the strict
// `YYYY-MM-DDTHH:mm:ss.SSSZ` form before it is rendered + (optionally) signed.
const resolveCommitTime = (raw: string): Effect.Effect<string, UpdateRollbackError> =>
  Effect.gen(function* () {
    const parsed = Date.parse(raw);
    if (Number.isNaN(parsed)) {
      return yield* new UpdateRollbackError({
        message: "commitTime must be a valid ISO 8601 timestamp.",
      });
    }
    // Re-stamp through the canonical ISO form (always ms + trailing Z, UTC) so
    // the served directive carries a commitTime both native clients can parse.
    return new Date(parsed).toISOString();
  });

const extractDirectiveCommitTime = (
  directiveBody: string,
): Effect.Effect<string, UpdateRollbackError> =>
  Effect.gen(function* () {
    const directive = yield* Effect.try({
      try: (): unknown => JSON.parse(directiveBody),
      catch: () =>
        new UpdateRollbackError({
          message: "directiveBody must be valid JSON.",
        }),
    });

    if (!isRecord(directive)) {
      return yield* new UpdateRollbackError({
        message: "directiveBody must decode to a JSON object.",
      });
    }

    if (directive["type"] !== "rollBackToEmbedded") {
      return yield* new UpdateRollbackError({
        message: 'directiveBody.type must be "rollBackToEmbedded".',
      });
    }

    const { parameters } = directive;
    if (!isRecord(parameters)) {
      return yield* new UpdateRollbackError({
        message: "directiveBody.parameters must be an object.",
      });
    }

    const { commitTime } = parameters;
    // The signed directive bytes are served verbatim (re-stamping would break
    // the supplied signature), so we cannot canonicalize them here — we can only
    // REJECT a form the native clients cannot parse. The publisher must sign
    // canonical-format bytes.
    if (!isCanonicalTimestamp(commitTime)) {
      return yield* new UpdateRollbackError({
        message:
          "directiveBody.parameters.commitTime must be canonical ISO 8601 with milliseconds and a trailing Z (e.g. 2026-05-06T14:00:00.000Z). The expo-updates client cannot parse other forms (no milliseconds, numeric timezone offsets), so the signed rollback would be rejected on-device.",
      });
    }

    return commitTime;
  });

const loadOptionalSignedRollbackPayload = (
  options: RollbackDirectiveOptions,
): Effect.Effect<SignedRollbackPayload | null, UpdateRollbackError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const hasAnySigningInput =
      options.directiveBodyFile !== undefined ||
      options.signatureFile !== undefined ||
      options.certificateChainFile !== undefined;

    if (!hasAnySigningInput) {
      return null;
    }

    if (!options.directiveBodyFile || !options.signatureFile || !options.certificateChainFile) {
      return yield* new UpdateRollbackError({
        message:
          "Signed rollback requires --directive-body-file, --signature-file, and --certificate-chain-file together.",
      });
    }

    const [directiveBody, signature, certificateChain] = yield* Effect.all(
      [
        fileSystem.readFileString(options.directiveBodyFile),
        fileSystem.readFileString(options.signatureFile),
        fileSystem.readFileString(options.certificateChainFile),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new UpdateRollbackError({
            message: `Failed to read signed rollback inputs: ${formatCause(cause)}`,
          }),
      ),
    );

    return {
      directiveBody,
      signature: signature.trim(),
      certificateChain: certificateChain.trimEnd(),
    } satisfies SignedRollbackPayload;
  });

// Auto-sign path (parity with `update publish --private-key-path`): read the
// code-signing config from app.json, load the RSA private key + certificate
// chain, then render + code-sign the rollback directive in-process. The directive
// body is platform-independent (it only carries `commitTime`), so a single signed
// triple is shared by every rolled-back platform — exactly like the file payload.
//
// Signs the bare directive body only; no `extra.signingInfo` project-binding is
// injected, which is correct for the DEVELOPMENT / self-signed certs self-hosted
// projects generate (no `expoProjectInformation` extension → the device skips the
// project-info cross-check). Matches the manifest signer's scope.
const buildAutoSignedRollback = (params: {
  readonly privateKeyPath: string;
  readonly expoConfig: ExpoConfig;
  readonly projectRoot: string;
  readonly commitTime: string;
}): Effect.Effect<SignedRollbackPayload, UpdateRollbackError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const codeSigning = yield* extractCodeSigningConfig(params.expoConfig).pipe(
      Effect.mapError((cause) => new UpdateRollbackError({ message: cause.message })),
    );
    if (codeSigning === undefined) {
      return yield* new UpdateRollbackError({
        message:
          "--private-key-path was provided but updates.codeSigningCertificate is not set in your Expo config. Add the certificate path to app.json.",
      });
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const certificateAbsolutePath = path.resolve(params.projectRoot, codeSigning.certificatePath);
    const [privateKeyPem, certificateChainPem] = yield* Effect.all(
      [
        fileSystem.readFileString(params.privateKeyPath),
        fileSystem.readFileString(certificateAbsolutePath),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new UpdateRollbackError({
            message: `Failed to read code-signing key/certificate: ${formatCause(cause)}`,
          }),
      ),
    );

    const directiveBody = buildRollbackDirectiveBody(params.commitTime);
    const { signature } = yield* signDirectiveBody({
      bodyBytes: directiveBody,
      privateKeyPem,
      certificatePem: certificateChainPem,
      keyid: codeSigning.keyid,
    });

    return {
      directiveBody,
      signature,
      certificateChain: certificateChainPem,
    } satisfies SignedRollbackPayload;
  });

/**
 * The directive to send with a rollback, or `undefined` to let the server date
 * and render it. That is the default for an unsigned one: the server dates it
 * after the live update, which this machine's clock may be behind.
 */
export const resolveRollbackDirective = (params: {
  readonly options: RollbackDirectiveOptions;
  readonly expoConfig: ExpoConfig;
  readonly projectRoot: string;
}): Effect.Effect<RollbackDirective | undefined, UpdateRollbackError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const { options } = params;
    const { privateKeyPath } = options;
    const fileSignedPayload = yield* loadOptionalSignedRollbackPayload(options);
    if (fileSignedPayload !== null) {
      // --private-key-path (auto-sign) and the --*-file escape hatch both produce a
      // signed triple; accepting both at once is ambiguous, so reject it up front.
      if (privateKeyPath !== undefined) {
        return yield* new UpdateRollbackError({
          message:
            "--private-key-path cannot be combined with the --directive-body-file/--signature-file/--certificate-chain-file options. Use one signing path or the other.",
        });
      }
      const directiveCommitTime = yield* extractDirectiveCommitTime(
        fileSignedPayload.directiveBody,
      );
      if (options.commitTime && options.commitTime !== directiveCommitTime) {
        return yield* new UpdateRollbackError({
          message: "commitTime must match directiveBody.parameters.commitTime in signed mode.",
        });
      }
      return fileSignedPayload;
    }
    if (privateKeyPath !== undefined) {
      return yield* buildAutoSignedRollback({
        privateKeyPath,
        expoConfig: params.expoConfig,
        projectRoot: params.projectRoot,
        commitTime: yield* resolveCommitTime(options.commitTime ?? new Date().toISOString()),
      });
    }
    return options.commitTime === undefined
      ? undefined
      : {
          directiveBody: buildRollbackDirectiveBody(yield* resolveCommitTime(options.commitTime)),
          signature: undefined,
          certificateChain: undefined,
        };
  });
