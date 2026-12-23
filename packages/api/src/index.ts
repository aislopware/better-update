// Root API
export { ManagementApi } from "./api";
export { RequestValidation } from "./request-validation";

// Auth
export { AuthContext } from "./auth/context";
export { Authentication } from "./auth/middleware";
export { Forbidden, Unauthorized } from "./auth/errors";
export { NotFound } from "./auth/ownership";

export type {
  Action,
  AuthContextShape,
  OrgRole,
  ProjectRole,
  Resource,
  Role,
} from "./auth/context";

// Domain schemas
export { AdminUser, AdminUserStatus, ListAdminUsersParams } from "./domain/admin";
export { AuditLog, AuditLogResourceType, AuditLogSource } from "./domain/audit-log";
export {
  csvList,
  DateTimeString,
  Id,
  JsonRecord,
  PaginationParams,
  Platform,
  UpdateRolloutBody,
  UploadHeaders,
  UuidLower,
} from "./domain/common";
export { BadRequest, Conflict } from "./domain/errors";
export {
  CreateProjectBody,
  DeleteProjectResult,
  ListProjectsParams,
  Project,
  ProjectLogoContentType,
  ProjectLogoUploadBody,
  ProjectLogoUploadResult,
  ProjectSort,
  ProjectSortColumn,
  UpdateProjectBody,
} from "./domain/project";
export {
  Branch,
  BranchSort,
  BranchSortColumn,
  CreateBranchBody,
  DeleteBranchResult,
  UpdateBranchBody,
} from "./domain/branch";
export {
  Channel,
  ChannelSort,
  ChannelSortColumn,
  CreateBranchRolloutBody,
  CreateChannelBody,
  DeleteChannelResult,
  NewChannelName,
  UpdateChannelBody,
} from "./domain/channel";
export { ListRuntimesParams, RuntimeAggregate } from "./domain/runtime";
export {
  BUILTIN_ENVIRONMENTS,
  CreateEnvironmentBody,
  DeleteEnvironmentResult,
  Environment,
  EnvironmentListResult,
  EnvironmentName,
  RenameEnvironmentBody,
} from "./domain/environment";
export {
  AssetRef,
  CreateUpdateBody,
  DeleteUpdateResult,
  ListPatchBasesParams,
  PatchBaseCandidate,
  RepublishBody,
  RepublishResult,
  Update,
  UpdateAssetEntry,
  UpdateSort,
  UpdateSortColumn,
} from "./domain/update";
export {
  Asset,
  AssetUploadBody,
  AssetUploadResult,
  PatchUploadBody,
  PatchUploadResult,
} from "./domain/asset";
export {
  BULK_IMPORT_MAX_ENTRIES,
  BulkImportEntry,
  BulkImportEnvVarsBody,
  BulkImportResult,
  CreateEnvVarBody,
  DeleteEnvVarResult,
  EnvVar,
  EnvVarDescription,
  EnvVarDescriptionText,
  EnvVarEnvironment,
  EnvVarExportItem,
  EnvVarExportResult,
  EnvVarLabel,
  EnvVarListScope,
  EnvVarRevision,
  EnvVarRevisionsResult,
  EnvVarScope,
  EnvVarValueEnvelope,
  EnvVarVisibility,
  resolveEnvVarOverrides,
  RollbackEnvVarBody,
  UpdateEnvVarBody,
  UpsertEnvVarDescriptionBody,
} from "./domain/env-var";
export {
  canonicalDeviceRoster,
  CreateRegistrationRequestBody,
  DeleteDeviceResult,
  Device,
  DeviceClass,
  DeviceIdentifier,
  DeviceRegistrationRequest,
  DeviceSort,
  DeviceSortColumn,
  ListDevicesParams,
  ListRegistrationRequestsParams,
  RegisterDeviceBody,
  UpdateDeviceBody,
} from "./domain/device";
export { AppleTeam, AppleTeamIdentifier, AppleTeamType } from "./domain/apple-team";
export {
  APPLE_CERTIFICATE_TYPE_LABELS,
  AppleCertificateType,
  isMacosCertificateType,
  MACOS_CERTIFICATE_TYPES,
} from "./domain/apple-certificate-type";
export {
  AppleDistributionCertificate,
  DeleteAppleDistributionCertificateResult,
  UploadAppleDistributionCertificateBody,
} from "./domain/apple-distribution-certificate";
export {
  ApplePushKey,
  ApplePushKeyId,
  DeleteApplePushKeyResult,
  UploadApplePushKeyBody,
} from "./domain/apple-push-key";
export {
  ApplePushCertificate,
  DeleteApplePushCertificateResult,
  UploadApplePushCertificateBody,
} from "./domain/apple-push-certificate";
export {
  ApplePayCertificate,
  DeleteApplePayCertificateResult,
  UploadApplePayCertificateBody,
} from "./domain/apple-pay-certificate";
export {
  ApplePassTypeCertificate,
  DeleteApplePassTypeCertificateResult,
  UploadApplePassTypeCertificateBody,
} from "./domain/apple-pass-type-certificate";
export {
  AscApiKey,
  AscApiKeyCredentials,
  AscApiKeyId,
  DeleteAscApiKeyResult,
  IssuerId,
  UploadAscApiKeyBody,
} from "./domain/asc-api-key";
export {
  AppleProvisioningProfile,
  BundleIdentifier,
  DeleteAppleProvisioningProfileResult,
  DistributionType,
  ListAppleProvisioningProfilesParams,
  ProfileDistributionType,
  UploadAppleProvisioningProfileBody,
} from "./domain/apple-provisioning-profile";
export {
  DeleteGoogleServiceAccountKeyResult,
  GoogleServiceAccountKey,
  UploadGoogleServiceAccountKeyBody,
} from "./domain/google-service-account-key";
export {
  CreateIosBundleConfigurationBody,
  DeleteIosBundleConfigurationResult,
  IosBundleConfiguration,
  UpdateIosBundleConfigurationBody,
} from "./domain/ios-bundle-configuration";
export {
  AppName,
  AppStoreLanguage,
  AppStoreSku,
  AscAppId,
  CompanyName,
  CreateIosAppMetadataBody,
  DeleteIosAppMetadataResult,
  IosAppMetadata,
  UpdateIosAppMetadataBody,
} from "./domain/ios-app-metadata";
export {
  AndroidReleaseStatus,
  AndroidSubmissionConfig,
  AndroidTrack,
  CreateAndroidSubmissionBody,
  CreateIosSubmissionBody,
  CreateSubmissionBody,
  DeleteSubmissionResult,
  IosSubmissionConfig,
  Rollout,
  Submission,
  SubmissionArchiveSource,
} from "./domain/submission";
export {
  CreateDesktopReleaseBody,
  DEFAULT_DESKTOP_CHANNEL,
  DeleteDesktopReleaseResult,
  DesktopRelease,
  DesktopReleaseChannel,
  ElectronBlockmapChunks,
  ListDesktopReleasesParams,
  SparkleDelta,
  UpdateDesktopReleaseBody,
} from "./domain/desktop-release";
export { desktopFeedUrls } from "./domain/desktop-feed-urls";
export type { DesktopFeedUrl } from "./domain/desktop-feed-urls";
export {
  AndroidApplicationIdentifier,
  AndroidPackageName,
  CreateAndroidApplicationIdentifierBody,
  DeleteAndroidApplicationIdentifierResult,
} from "./domain/android-application-identifier";
export {
  AndroidUploadKeystore,
  DeleteAndroidUploadKeystoreResult,
  UploadAndroidUploadKeystoreBody,
} from "./domain/android-upload-keystore";
export {
  AndroidBuildCredentials,
  CreateAndroidBuildCredentialsBody,
  DeleteAndroidBuildCredentialsResult,
  UpdateAndroidBuildCredentialsBody,
} from "./domain/android-build-credentials";
export {
  AndroidBuildKeystore,
  IosBuildDistributionCertificate,
  IosBuildProvisioningProfile,
  ResolveBuildCredentialsAndroidBody,
  ResolveBuildCredentialsAndroidResult,
  ResolveBuildCredentialsBody,
  ResolveBuildCredentialsIosBody,
  ResolveBuildCredentialsIosResult,
  ResolveBuildCredentialsResult,
} from "./domain/build-credentials";
export {
  ArtifactFormat,
  Build,
  BuildArtifact,
  BuildAudience,
  BuildPlatform,
  BuildSort,
  BuildSortColumn,
  BuildWithArtifact,
  CompleteBuildBody,
  CreateBuildBody,
  DeleteBuildResult,
  DESKTOP_ARTIFACT_FORMATS,
  DesktopArch,
  DesktopArtifactFormat,
  DesktopBuildMetadata,
  DesktopPlatform,
  Distribution,
  INTERNAL_DISTRIBUTIONS,
  InstallLinkResult,
  isDesktopArtifactFormat,
  isDesktopPlatform,
  isOtaInstallableDistribution,
  LinuxArtifactFormat,
  MacosArtifactFormat,
  MacosBuildMetadata,
  MacosNotarization,
  OTA_INSTALLABLE_DISTRIBUTIONS,
  readDesktopBuildMetadata,
  readMacosBuildMetadata,
  WindowsArtifactFormat,
  ReserveBuildResult,
  STORE_DISTRIBUTIONS,
} from "./domain/build";
export {
  BuildCompatibilityChannel,
  BuildCompatibilityMatrixResult,
  CompatibilityChannelInfo,
  MissingRuntimeVersionBuild,
} from "./domain/build-compatibility";
export {
  BuildInstallArtifact,
  CompleteInstallArtifactBody,
  CompleteInstallArtifactResult,
  InstallArtifactUploadReservation,
  ReserveInstallArtifactBody,
} from "./domain/install-artifact";
export {
  BuildDebugArtifact,
  CompleteDebugArtifactBody,
  CompleteSourcemapBody,
  DebugArtifactType,
  DebugDownloadResult,
  DebugUploadReservation,
  ListDebugArtifactsResult,
  ReserveDebugArtifactBody,
  ReserveSourcemapBody,
  UpdateSourcemap,
} from "./domain/debug-artifact";
export {
  AdoptionParams,
  AdoptionResult,
  ChannelAnalyticsParams,
  ChannelAnalyticsResult,
  DeliveryParams,
  DeliveryResult,
  DesktopAnalyticsParams,
  DesktopAnalyticsResult,
  PeriodLiteral,
  PlatformParams,
  PlatformResult,
  UpdateAnalyticsParams,
  UpdateAnalyticsResult,
} from "./domain/analytics";
export {
  AgeRecipient,
  EncryptionKeyKind,
  KeyFingerprint,
  RegisterEncryptionKeyBody,
  UserEncryptionKey,
} from "./domain/user-encryption-key";
export {
  AddVaultWrapBody,
  BootstrapVaultBody,
  EnvVaultRecipientKind,
  EnvVaultWrapInput,
  OrgVault,
  OrgVaultKeyWrap,
  RecipientVaultKey,
  VaultRecipientRef,
  VaultRecipients,
  VaultVersion,
  VaultWrapInput,
} from "./domain/org-vault";
export {
  AccountKey,
  AccountKeyEscrow,
  AccountKeyKdfParams,
  AccountKeyList,
  Ed25519PublicKey,
  RegisterAccountKeyBody,
  ResealAccountKeyBody,
} from "./domain/account-key";
export {
  AddEnvVaultWrapBody,
  CutoverEnvVaultBody,
  EnvVaultCredentialDeks,
  EnvVaultDekRef,
  EnvVaultDekUpdate,
  EnvVaultRecipientRef,
  EnvVaultRecipients,
  OrgEnvVaultKeyWrap,
  RecipientEnvVaultKey,
  RotateEnvVaultBody,
} from "./domain/env-vault";
export {
  PasskeyStepUpBody,
  PasskeyStepUpResult,
  WEB_ENV_STEP_UP_REQUIRED_MESSAGE,
  WEB_ENV_STEP_UP_TTL_MS,
} from "./domain/web-vault";
export {
  Ciphertext,
  CredentialDekRef,
  CredentialDekUpdate,
  CredentialType,
  encryptedEnvelopeFields,
  RotateVaultBody,
  VaultCredentialDeks,
  WrappedDek,
} from "./domain/encrypted-credential";
export {
  CreatedRobotAccount,
  CreateRobotAccountBody,
  RobotAccount,
  RobotAccountList,
  RotatedRobotAccountBearer,
  UpdateRobotAccountBody,
} from "./domain/robot-account";
export {
  CreateInvitationBody,
  Invitation,
  InvitationList,
  InvitationProjectGrant,
} from "./domain/invitation";
export {
  boundProjectIdsField,
  CredentialBinding,
  CredentialBindingList,
  CredentialBindingPlan,
  CredentialBindingPlanItem,
  CredentialBindingType,
  credentialCreateBindingField,
  OrgCredentialBinding,
} from "./domain/credential-binding";
export type { CredentialBindingTypeValue } from "./domain/credential-binding";
export {
  AllProjectsMembership,
  MemberProjectMembership,
  MemberProjectMemberships,
  MemberProjectMembershipsList,
  ProjectMember,
  ProjectMemberList,
  ProjectMemberPrincipalType,
  ProjectMemberRole,
  RemoveProjectMemberParams,
  SetAllProjectsMembershipBody,
  UpdateProjectMemberBody,
  UpsertProjectMemberBody,
} from "./domain/project-member";

export { FingerprintDetail } from "./groups/fingerprints";
export {
  Organization,
  OrganizationLogoContentType,
  OrganizationLogoUploadBody,
  OrganizationLogoUploadResult,
  UpdateOrganizationBody,
} from "./domain/organization";

export {
  AvatarContentType,
  AvatarResult,
  AvatarUploadBody,
  AvatarUploadResult,
  Me,
  MeOrganization,
  MeUser,
} from "./domain/me";
export {
  CreateWebhookBody,
  DeleteWebhookResult,
  UpdateWebhookBody,
  Webhook,
  WebhookEventName,
  WebhookWithSecret,
} from "./domain/webhook";
