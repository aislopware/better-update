import { BASE_EXIT_CODES } from "./command-errors";

// CI scripts branch on these codes (skills/better-update/references/cli.md,
// "Exit codes"): changing one is a breaking change, so it is spelled out here.
const DOCUMENTED = {
  1: "AppStoreError Conflict EnvResourceNotFoundError FingerprintMismatchError Forbidden NotFound OrgError ServerError",
  2: "BadRequest BuildProfileError ChannelCommandError CredentialValidationError FingerprintError IdentityError InteractiveProhibitedError InvalidArgumentError RuntimeVersionError UpdateCommandError UpdatePromoteError UpdateRollbackError",
  3: "AuthRequiredError DirtyRepoError LoginError Unauthorized",
  4: "AppleAuthError ProjectNotLinkedError",
  5: "CredentialsJsonError MissingCredentialsError",
  6: "ApnsKeyLimitError AppleConnectError AppleIdGenerateFailedError ArtifactNotFoundError BuildFailedError CertificateLimitError CodesignError KeychainError NativeRunError NotarizationError PlatformError PlistError ProvisioningError StagingError",
  7: "BaseDownloadError BsdiffError CompleteError EnvExportError PatchUploadError PresignedUrlExpiredError ReserveError UpdatePublishError UploadFailedError",
} as const;

describe("the exit code of each error tag", () => {
  it("is the documented table", () => {
    const documented = Object.fromEntries(
      Object.entries(DOCUMENTED).flatMap(([code, tags]) =>
        tags.split(" ").map((tag) => [tag, Number(code)] as const),
      ),
    );
    expect(BASE_EXIT_CODES).toStrictEqual(documented);
  });
});
