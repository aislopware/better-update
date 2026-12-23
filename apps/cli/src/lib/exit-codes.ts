/* eslint-disable eslint/max-classes-per-file -- dedicated error-taxonomy module: each error class is a small, purpose-built tag used across the CLI for Effect.catchTag */

import { Data } from "effect";

export class AuthRequiredError extends Data.TaggedError("AuthRequiredError")<{
  readonly message: string;
  /** Set when signing in cannot fix it: the refused credential is a robot token. */
  readonly robotToken?: true;
}> {}

export class LoginError extends Data.TaggedError("LoginError")<{
  readonly message: string;
}> {}

export class OrgError extends Data.TaggedError("OrgError")<{
  readonly message: string;
}> {}

/** An answer the API does not declare: a 429, a 5xx, or a proxy's own error. */
export class ServerError extends Data.TaggedError("ServerError")<{
  readonly message: string;
  readonly status: number;
}> {}

export class ProjectNotLinkedError extends Data.TaggedError("ProjectNotLinkedError")<{
  readonly message: string;
}> {}

export class UploadFailedError extends Data.TaggedError("UploadFailedError")<{
  readonly message: string;
}> {}

export class BuildProfileError extends Data.TaggedError("BuildProfileError")<{
  readonly message: string;
}> {}

export class RuntimeVersionError extends Data.TaggedError("RuntimeVersionError")<{
  readonly message: string;
}> {}

export class MissingCredentialsError extends Data.TaggedError("MissingCredentialsError")<{
  readonly message: string;
  readonly hint: string;
}> {}

export class BuildFailedError extends Data.TaggedError("BuildFailedError")<{
  readonly step: string;
  readonly exitCode: number;
  readonly message: string;
}> {}

export class ReserveError extends Data.TaggedError("ReserveError")<{
  readonly message: string;
}> {}

export class CompleteError extends Data.TaggedError("CompleteError")<{
  readonly message: string;
}> {}

export class PresignedUrlExpiredError extends Data.TaggedError("PresignedUrlExpiredError")<{
  readonly message: string;
}> {}

export class ArtifactNotFoundError extends Data.TaggedError("ArtifactNotFoundError")<{
  readonly message: string;
}> {}

export class KeychainError extends Data.TaggedError("KeychainError")<{
  readonly message: string;
}> {}

export class ProvisioningError extends Data.TaggedError("ProvisioningError")<{
  readonly message: string;
}> {}

export class XcodeProjectError extends Data.TaggedError("XcodeProjectError")<{
  readonly message: string;
}> {}

export class EnvExportError extends Data.TaggedError("EnvExportError")<{
  readonly message: string;
}> {}

export class UpdatePublishError extends Data.TaggedError("UpdatePublishError")<{
  readonly message: string;
}> {}

/**
 * A failure that struck after the command had already changed something (a
 * partial `update publish`: iOS live, Android failed). It wraps the ORIGINAL
 * failure — a tagged error or a defect — whose tag and exit code the command
 * boundary reports unchanged, and adds what was done: `data` becomes the
 * `--json` error envelope's `data`, `detail` is appended to the human message.
 *
 * Its own tag is in no exit-code map and is not `AuthRequiredError`, so the
 * boundary's auto-login retry can never re-run a command that already had
 * effects (a retried publish would publish the live platform a second time).
 */
export class PartialCompletionError extends Data.TaggedError("PartialCompletionError")<{
  readonly message: string;
  readonly failure: unknown;
  readonly data: unknown;
  readonly detail: string;
}> {}

export class UpdateRollbackError extends Data.TaggedError("UpdateRollbackError")<{
  readonly message: string;
}> {}

export class UpdatePromoteError extends Data.TaggedError("UpdatePromoteError")<{
  readonly message: string;
}> {}

export class CredentialValidationError extends Data.TaggedError("CredentialValidationError")<{
  readonly message: string;
}> {}

export class IdentityError extends Data.TaggedError("IdentityError")<{
  readonly message: string;
}> {}

export class AppleAuthError extends Data.TaggedError("AppleAuthError")<{
  readonly message: string;
}> {}

export class AppStoreError extends Data.TaggedError("AppStoreError")<{
  readonly message: string;
}> {}

export class InvalidArgumentError extends Data.TaggedError("InvalidArgumentError")<{
  readonly message: string;
}> {}

export class InteractiveProhibitedError extends Data.TaggedError("InteractiveProhibitedError")<{
  readonly message: string;
}> {}

export class CredentialsJsonError extends Data.TaggedError("CredentialsJsonError")<{
  readonly message: string;
}> {}

export class DirtyRepoError extends Data.TaggedError("DirtyRepoError")<{
  readonly message: string;
}> {}

export class StagingError extends Data.TaggedError("StagingError")<{
  readonly message: string;
}> {}

export class BsdiffError extends Data.TaggedError("BsdiffError")<{
  readonly message: string;
}> {}

export class PatchUploadError extends Data.TaggedError("PatchUploadError")<{
  readonly message: string;
}> {}

export class BaseDownloadError extends Data.TaggedError("BaseDownloadError")<{
  readonly message: string;
}> {}

export class FingerprintMismatchError extends Data.TaggedError("FingerprintMismatchError")<{
  readonly message: string;
  readonly localHash: string;
  readonly providedHash: string;
}> {}

export class CodesignError extends Data.TaggedError("CodesignError")<{
  readonly message: string;
}> {}

export class NotarizationError extends Data.TaggedError("NotarizationError")<{
  readonly message: string;
}> {}

export class PlistError extends Data.TaggedError("PlistError")<{
  readonly message: string;
}> {}
