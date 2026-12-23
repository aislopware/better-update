import type {
  AppleCertificateType as ApiAppleCertificateType,
  ArtifactFormat as ApiArtifactFormat,
  AuditLogResourceType as ApiAuditLogResourceType,
} from "@better-update/api";

import type { StoredAuditLogSource } from "./authz-models";

export type Platform = "ios" | "android";

/** Build target platforms: the OTA {@link Platform}s plus the desktop ones (never updated over the air). */
export type BuildPlatform = Platform | "macos" | "windows" | "linux";

/** The build platforms that take OTA updates — the filter for every OTA query over `builds`. */
export const OTA_PLATFORMS: readonly Platform[] = ["ios", "android"];

export type Distribution =
  | "app-store"
  | "ad-hoc"
  | "development"
  | "enterprise"
  | "simulator"
  | "play-store"
  | "direct"
  | "developer-id";

export type ArtifactFormat = typeof ApiArtifactFormat.Type;

export type DistributionType = "APP_STORE" | "AD_HOC" | "ENTERPRISE" | "DEVELOPMENT";
/** A stored profile's kind: the iOS kinds plus macOS Developer ID (`MAC_APP_DIRECT`). */
export type ProfileDistributionType = DistributionType | "DEVELOPER_ID";
export type AppleTeamType = "IN_HOUSE" | "COMPANY_ORGANIZATION" | "INDIVIDUAL";

// Same single-source treatment as AuditLogResourceType below: the certificate
// kinds live in the contract (packages/api/src/domain/apple-certificate-type.ts)
// and the server re-exports the union so db/schema can narrow the column.
export type AppleCertificateType = ApiAppleCertificateType;

export type EnvVarVisibility = "plaintext" | "sensitive";
export type EnvVarScope = "project" | "global";

// An env var's environment is any of the org's environments (built-in or
// user-defined), validated against the environments set at write time.
export type EnvVarEnvironment = string;

// Derived from the contract's `AuditLogResourceType` literal so the server
// type stays a single source with the API schema (add new resource types in
// packages/api/src/domain/audit-log.ts only).
export type AuditLogResourceType = typeof ApiAuditLogResourceType.Type;

export type DeviceClass = "IPHONE" | "IPAD" | "MAC" | "UNKNOWN";

export type AnalyticsPeriod = "1d" | "7d" | "30d" | "90d";

// Permission scalars, IAM policy types, and the CurrentActor shape live in
// ./authz-models; the re-export keeps downstream `./models` consumers unchanged.
export type {
  Action,
  CredentialBindingType,
  CurrentActor,
  ObjectRef,
  OrgRole,
  ProjectPrincipalType,
  ProjectRole,
  Resource,
  StoredAuditLogSource,
} from "./authz-models";

export type EncryptionKeyKind = "device" | "recovery" | "machine";

export interface ProjectModel {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly slug: string;
  readonly createdAt: string;
  readonly lastActivityAt: string;
  /** ISO-8601 timestamp the project was archived (read-only); `null` when active. */
  readonly archivedAt: string | null;
  /** Absolute public CDN URL of the project logo; `null` when none is set. */
  readonly logoUrl: string | null;
  readonly branchCount: number;
  readonly channelCount: number;
  readonly updateCount: number;
}

export interface BranchModel {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly isBuiltin: boolean;
  readonly createdAt: string;
  readonly updateCount: number;
  readonly channelNames: readonly string[];
  readonly latestUpdateAt: string | null;
}

export interface ChannelModel {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly branchId: string;
  // Resolved at read time (branches join); absent on paths that never
  // surface names (manifest serving, cache bumps). `| undefined` keeps
  // spread-overrides legal under exactOptionalPropertyTypes.
  readonly branchName?: string | undefined;
  readonly rolloutTargetBranchName?: string | undefined;
  readonly branchMappingJson: string | null;
  readonly cacheVersion: number;
  readonly isPaused: boolean;
  readonly isBuiltin: boolean;
  readonly createdAt: string;
}

/** A user-defined organization environment row (built-ins are virtual). */
export interface EnvironmentModel {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly createdAt: string;
}

export interface UpdateAssetRefModel {
  readonly hash: string;
  readonly key: string;
  readonly isLaunch: boolean;
  readonly contentChecksum?: string | undefined;
}

export interface UpdateModel {
  readonly id: string;
  readonly branchId: string;
  // Resolved at read time (branches join); absent on insert-shaped values.
  readonly branchName?: string | undefined;
  readonly runtimeVersion: string;
  readonly platform: Platform;
  readonly message: string;
  readonly metadataJson: string;
  readonly extraJson: string | null;
  readonly groupId: string;
  readonly rolloutPercentage: number;
  readonly isRollback: boolean;
  readonly signature: string | null;
  readonly certificateChain: string | null;
  readonly manifestBody: string | null;
  readonly directiveBody: string | null;
  readonly fingerprintHash: string | null;
  readonly gitCommit: string | null;
  readonly gitDirty: boolean;
  readonly isEmbedded: boolean;
  readonly totalAssetSize: number;
  readonly createdAt: string;
}

export interface AssetModel {
  readonly hash: string;
  readonly contentType: string;
  readonly fileExt: string;
  readonly byteSize: number;
  readonly r2Key: string;
  readonly contentChecksum: string;
  readonly createdAt: string;
}

export interface DeviceModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string | null;
  readonly identifier: string;
  readonly name: string;
  readonly model: string | null;
  readonly deviceClass: DeviceClass;
  readonly enabled: boolean;
  readonly appleDevicePortalId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DeviceRegistrationRequestModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string | null;
  readonly createdByUserId: string;
  readonly deviceNameHint: string | null;
  readonly deviceClassHint: DeviceClass | null;
  readonly expiresAt: string;
  readonly consumedAt: string | null;
  readonly consumedDeviceId: string | null;
  readonly createdAt: string;
}

export interface AppleTeamModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string;
  readonly appleTeamType: AppleTeamType;
  readonly name: string | null;
  /**
   * Protected-team flag (GITLAB-RBAC-SPEC §3b) — gates team-level
   * interactions (creating credentials under the team, devices) and seeds
   * new child rows' own `isProtected`; existing children keep their per-row
   * flag (team-less ASC keys are created protected).
   */
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AppleDistributionCertificateModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string;
  readonly serialNumber: string;
  readonly certificateType: AppleCertificateType;
  readonly developerIdIdentifier: string | null;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly r2Key: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ApplePushKeyModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string;
  readonly keyId: string;
  readonly r2Key: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ApplePushCertificateModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string;
  readonly bundleIdentifier: string;
  readonly serialNumber: string;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly r2Key: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ApplePayCertificateModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string;
  readonly merchantIdentifier: string;
  readonly serialNumber: string;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly r2Key: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ApplePassTypeCertificateModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string;
  readonly passTypeIdentifier: string;
  readonly serialNumber: string;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly r2Key: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// Vault recipient / wrap / credential-rotation models live in `./vault-models`
// (extracted to keep this file under the line cap). `EncryptionKeyKind` stays
// here as a shared primitive.

export interface AscApiKeyModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string | null;
  readonly keyId: string;
  /** `null` for an individual App Store Connect key, which has no issuer. */
  readonly issuerId: string | null;
  readonly name: string;
  readonly roles: string;
  readonly r2Key: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AppleProvisioningProfileModel {
  readonly id: string;
  readonly organizationId: string;
  readonly appleTeamId: string;
  readonly appleDistributionCertificateId: string | null;
  readonly bundleIdentifier: string;
  readonly distributionType: ProfileDistributionType;
  readonly developerPortalIdentifier: string | null;
  readonly profileName: string | null;
  readonly validUntil: string | null;
  readonly r2Key: string;
  readonly isManaged: boolean;
  readonly deviceRosterHash: string | null;
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GoogleServiceAccountKeyModel {
  readonly id: string;
  readonly organizationId: string;
  readonly clientEmail: string;
  readonly privateKeyId: string;
  readonly googleProjectId: string;
  readonly clientId: string | null;
  readonly r2Key: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  /** Protected-credential flag (GITLAB-RBAC-SPEC §3b) — per-row, no parent. */
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface IosBundleConfigurationModel {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly bundleIdentifier: string;
  readonly distributionType: DistributionType;
  readonly appleTeamId: string;
  readonly appleDistributionCertificateId: string | null;
  readonly appleProvisioningProfileId: string | null;
  readonly applePushKeyId: string | null;
  readonly ascApiKeyId: string | null;
  readonly targetName: string | null;
  readonly parentBundleIdentifier: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AndroidApplicationIdentifierModel {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly packageName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AndroidUploadKeystoreModel {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string | null;
  readonly keyAlias: string;
  readonly r2Key: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  readonly md5Fingerprint: string | null;
  readonly sha1Fingerprint: string | null;
  readonly sha256Fingerprint: string | null;
  readonly keystoreType: "JKS" | "PKCS12" | null;
  /** notAfter of the signing certificate, read by the CLI at upload. */
  readonly validUntil: string;
  /** Protected-credential flag (GITLAB-RBAC-SPEC §3b) — per-row, no parent. */
  readonly isProtected: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AndroidBuildCredentialsModel {
  readonly id: string;
  readonly organizationId: string;
  readonly androidApplicationIdentifierId: string;
  readonly androidUploadKeystoreId: string | null;
  readonly googleServiceAccountKeyForSubmissionsId: string | null;
  readonly googleServiceAccountKeyForFcmV1Id: string | null;
  readonly name: string;
  readonly isDefault: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// Env var metadata + revision models live in ./env-var-models (kept out of this
// file to stay under the max-lines budget), mirroring ./submission-models.

export interface BuildArtifactModel {
  readonly r2Key: string;
  readonly format: ArtifactFormat;
  readonly contentType: string;
  readonly byteSize: number;
  readonly sha256: string;
}

export interface BuildModel {
  readonly id: string;
  readonly projectId: string;
  readonly platform: BuildPlatform;
  readonly profile: string;
  readonly distribution: Distribution;
  readonly runtimeVersion: string | null;
  readonly appVersion: string | null;
  readonly buildNumber: string | null;
  readonly bundleId: string | null;
  readonly gitRef: string | null;
  readonly gitCommit: string | null;
  readonly gitDirty: boolean;
  readonly message: string | null;
  readonly metadataJson: string;
  readonly fingerprintHash: string | null;
  readonly createdAt: string;
}

/**
 * Universal APK attached to an `aab` build so a device can install it. Same
 * upload key as the bundle, produced by the CLI from the same Gradle run.
 */
export interface BuildInstallArtifactModel {
  readonly r2Key: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly createdAt: string;
}

export interface BuildWithArtifactModel extends BuildModel {
  readonly artifact: BuildArtifactModel | null;
  readonly installArtifact: BuildInstallArtifactModel | null;
}

// Debug artifact (crash-symbolication) models live in ./debug-artifact-models
// (kept out of this file for the max-lines budget), mirroring ./env-var-models.

export interface BuildCompatibilityChannelModel {
  readonly channelId: string;
  readonly updateCount: number;
  readonly latestUpdateId: string | null;
  readonly latestUpdateMessage: string | null;
  readonly latestUpdateCreatedAt: string | null;
}

export interface CompatibilityChannelInfoModel {
  readonly channelId: string;
  readonly channelName: string;
  readonly isPaused: boolean;
  readonly rolloutActive: boolean;
}

export interface MissingRuntimeVersionBuildModel {
  readonly channelId: string;
  readonly channelName: string;
  readonly platform: Platform;
  readonly runtimeVersion: string;
  readonly updateCount: number;
  readonly latestUpdateId: string;
  readonly latestUpdateMessage: string;
  readonly latestUpdateCreatedAt: string;
  readonly rolloutActive: boolean;
}

export interface BuildCompatibilityMatrixModel {
  readonly channels: readonly CompatibilityChannelInfoModel[];
  readonly channelStatusByKey: Readonly<Record<string, readonly BuildCompatibilityChannelModel[]>>;
  readonly missingRuntimeVersions: readonly MissingRuntimeVersionBuildModel[];
}

export interface AuditLogModel {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly actorId: string | null;
  readonly actorEmail: string;
  readonly action: string;
  readonly resourceType: AuditLogResourceType;
  readonly resourceId: string | null;
  readonly metadata: string | null;
  readonly source: StoredAuditLogSource;
  readonly createdAt: string;
}

// Analytics read models live in analytics-models.ts (extracted for the line
// budget).
