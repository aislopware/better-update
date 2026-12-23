import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compact } from "@better-update/type-guards";
import { Effect, Schema } from "effect";

import type { CreateSubmissionBody, Submission } from "@better-update/api";

import { PartialCompletionError } from "../lib/exit-codes";
import { downloadToFile, fetchBytes } from "../lib/fetch-bytes";
import { formatCause } from "../lib/format-error";
import { acquireBuildTempDir } from "../lib/temp-dir";

import type { UploadFailedError } from "../lib/exit-codes";
import type { ApiClient } from "../services/api-client";

export class CliSubmitError extends Schema.TaggedError<CliSubmitError>()("CliSubmitError", {
  code: Schema.String,
  message: Schema.String,
}) {}

type CreatePayload = typeof CreateSubmissionBody.Type;

interface ResolvedSubmissionInput {
  readonly projectId: string;
  readonly platform: "ios" | "android";
  readonly profileName: string;
  readonly archiveSource: "build" | "path" | "url";
  readonly buildId: string | undefined;
  readonly archiveUrl: string | undefined;
  readonly iosConfig?: CreatePayload["iosConfig"];
  readonly androidConfig?: CreatePayload["androidConfig"];
  /** False when the iOS binary uploaded but TestFlight config did not complete. */
  readonly metadataComplete?: boolean | undefined;
  /** CFBundleVersion of the uploaded build — the iOS idempotency key server-side. */
  readonly buildVersion?: string | undefined;
  /** The version code Google Play read from the bundle; only reported, never recorded. */
  readonly versionCode?: number | undefined;
  /** A TestFlight failure the caller raises after the record; kept if recording fails too. */
  readonly metadataError?: CliSubmitError | null;
  /** How to submit this iOS build again, when repeating the caller's own command would not. */
  readonly resubmitCommand?: string | undefined;
}

/**
 * The upload cannot be undone, so the failure says what is on the store. It is
 * wrapped so that a refused login cannot re-run the command and upload again.
 */
const recordFailure = (resolved: ResolvedSubmissionInput, cause: unknown) => {
  const isIos = resolved.platform === "ios";
  const rerun =
    resolved.resubmitCommand === undefined
      ? "Run the submit again to add the missing record."
      : `Add the missing record with: ${resolved.resubmitCommand}`;
  const failure = new CliSubmitError({
    code: "SUBMISSION_CREATE_FAILED",
    message: `The binary is already on ${isIos ? "App Store Connect" : "Google Play"}, but recording the submission in better-update failed: ${formatCause(cause)}`,
  });
  return new PartialCompletionError({
    message: failure.message,
    failure,
    data: {
      uploaded: true,
      platform: resolved.platform,
      metadataComplete: resolved.metadataComplete ?? true,
      ...compact({
        buildId: resolved.buildId,
        buildVersion: resolved.buildVersion,
        versionCode: resolved.versionCode,
        metadataError: resolved.metadataError?.message,
      }),
    },
    detail: [
      ...(resolved.metadataError
        ? [`TestFlight configuration also failed: ${resolved.metadataError.message}`]
        : []),
      isIos
        ? `${rerun}\nA build that App Store Connect already has is not uploaded twice.`
        : "Do not submit this bundle again: Google Play refuses a version code it already has. Only the record in better-update is missing.",
    ].join("\n"),
  });
};

const shellArg = (value: string): string =>
  /^[\w./:@-]+$/u.test(value) ? value : `'${value.replaceAll("'", String.raw`'\''`)}'`;

/**
 * Submits this stored build, where repeating the user's own command would build
 * again (`build --auto-submit`) or pick a newer build (`submit --latest`).
 * Without the notes, the rerun would skip TestFlight and record the submission
 * as complete. They follow a `=` because notes often start with a `-`.
 */
export const resubmitCommand = (build: {
  readonly platform: "ios" | "android";
  readonly profileName: string;
  readonly buildId: string;
  readonly whatToTest?: string | undefined;
}): string =>
  [
    `better-update submit --platform ${build.platform} --profile ${shellArg(build.profileName)} --id ${build.buildId}`,
    ...(build.platform === "ios" && build.whatToTest !== undefined
      ? [`--what-to-test=${shellArg(build.whatToTest)}`]
      : []),
  ].join(" ");

/**
 * The TestFlight failure of a recorded iOS submission. Raise it only after the
 * record exists, so the dashboard shows the incomplete build rather than nothing.
 */
export const testFlightFailure = (params: {
  readonly error: CliSubmitError;
  readonly buildId: string | undefined;
  readonly buildVersion: string | undefined;
  readonly submissionId: string;
  /** Absent when the archive is no stored build: then only the caller's own command names it. */
  readonly resubmitCommand: string | undefined;
}) => {
  const rerun =
    params.resubmitCommand === undefined
      ? "Run the same submit again to apply it."
      : `Apply it with: ${params.resubmitCommand}`;
  return new PartialCompletionError({
    message: params.error.message,
    failure: params.error,
    data: {
      uploaded: true,
      platform: "ios",
      ...compact({ buildId: params.buildId, buildVersion: params.buildVersion }),
      metadataComplete: false,
      submissionId: params.submissionId,
    },
    detail: `The binary is on App Store Connect and the submission is recorded. Only the TestFlight configuration is missing. ${rerun}\nA build that App Store Connect already has is not uploaded twice.`,
  });
};

/** Record a submission. Call it only once the store has the binary: see {@link recordFailure}. */
export const createSubmissionViaApi = (
  api: ApiClient,
  resolved: ResolvedSubmissionInput,
): Effect.Effect<Submission, PartialCompletionError> =>
  api.submissions
    .create({
      params: { projectId: resolved.projectId },
      payload: {
        platform: resolved.platform,
        profileName: resolved.profileName,
        archiveSource: resolved.archiveSource,
        ...compact({
          buildId: resolved.buildId,
          archiveUrl: resolved.archiveUrl,
          iosConfig: resolved.iosConfig,
          androidConfig: resolved.androidConfig,
          metadataComplete: resolved.metadataComplete,
          buildVersion: resolved.buildVersion,
        }),
      },
    })
    .pipe(Effect.mapError((cause) => recordFailure(resolved, cause)));

/** The `--json` result of a finished submit. */
export interface SubmittedResult {
  readonly status: "submitted";
  readonly submission: Submission;
}

/**
 * For a stored build `archiveUrl` is an install link that carries a download
 * token, which must not end up in a CI log.
 */
export const submittedResult = (submission: Submission): SubmittedResult => ({
  status: "submitted",
  submission:
    submission.archiveSource === "build" ? { ...submission, archiveUrl: null } : submission,
});

// ── Archive resolution (shared) ──────────────────────────────────────────────

export interface ArchiveRef {
  readonly source: "build" | "path" | "url";
  readonly value: string;
}

/** A local `path` archive may be given as a plain path or a `file://` URL. */
export const localPathFromArchiveValue = (value: string): string =>
  value.startsWith("file://") ? fileURLToPath(value) : value;

const readLocalFile = (
  filePath: string,
  errorCode: string,
  errorMessageFmt: (cause: unknown) => string,
) =>
  Effect.tryPromise({
    try: async () => readFile(filePath),
    catch: (cause) =>
      new CliSubmitError({
        code: errorCode,
        message: errorMessageFmt(cause),
      }),
  });

const downloadFailed = (cause: UploadFailedError) =>
  new CliSubmitError({ code: "SUBMISSION_ARCHIVE_DOWNLOAD_FAILED", message: cause.message });

const stagingFailed = (cause: unknown) =>
  new CliSubmitError({
    code: "SUBMISSION_ARCHIVE_WRITE_FAILED",
    message: `Failed to stage the archive: ${formatCause(cause)}`,
  });

export const readArchiveBytes = (archive: ArchiveRef): Effect.Effect<Uint8Array, CliSubmitError> =>
  archive.source === "path"
    ? readLocalFile(
        localPathFromArchiveValue(archive.value),
        "SUBMISSION_ARCHIVE_READ_FAILED",
        (cause) => `Failed to read archive at ${archive.value}: ${formatCause(cause)}`,
      )
    : fetchBytes(archive.value, "the archive").pipe(Effect.mapError(downloadFailed));

const downloadArchiveToTempFile = (url: string, extension: string) =>
  Effect.gen(function* () {
    const dir = yield* acquireBuildTempDir.pipe(Effect.mapError(stagingFailed));
    const outputPath = path.join(dir, `submit${extension}`);
    yield* downloadToFile({ url, outputPath, label: "the archive" }).pipe(
      Effect.catchTags({
        UploadFailedError: (cause) => Effect.fail(downloadFailed(cause)),
        PlatformError: (cause) => Effect.fail(stagingFailed(cause)),
      }),
    );
    return outputPath;
  });

/**
 * Resolve an archive to a **local file path** on disk, downloading remote
 * (`build`/`url`) sources first. Store upload tools (`altool`) require a path
 * they can open — handing them an https URL fails. A download is removed when
 * the scope closes; a `path` archive is the user's own file and is left alone.
 */
export const resolveLocalArchivePath = (archive: ArchiveRef, extension: string) =>
  archive.source === "path"
    ? Effect.succeed(localPathFromArchiveValue(archive.value))
    : downloadArchiveToTempFile(archive.value, extension);
