/**
 * The App Store Connect `certificateType` values a stored certificate kind can
 * appear under. Listing or matching a certificate on Apple by one type alone
 * misses the others:
 *
 * - Developer ID Application certificates issued since Apple's G2 intermediate
 *   (every one created in recent years) are `DEVELOPER_ID_APPLICATION_G2`, a
 *   value `@expo/apple-utils` has no enum member for; older ones stay
 *   `DEVELOPER_ID_APPLICATION`. Apple counts both against one limit.
 * - The universal "Apple Distribution" / "Apple Development" certificates (what
 *   Xcode and the portal create) are `DISTRIBUTION` / `DEVELOPMENT`; the
 *   iOS-only ones (what the CLI creates) are `IOS_DISTRIBUTION` /
 *   `IOS_DEVELOPMENT`. Both are stored as `IOS_*`, and both can back an iOS
 *   profile.
 * - `DEVELOPER_ID_INSTALLER` certificates are not in the API at all.
 */
// @expo/apple-utils is ncc-bundled CJS; the enums are read off the default import.
import AppleUtils from "@expo/apple-utils";

import type { AppleCertificateType } from "./apple-certificate-type";

// eslint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-enum-assignment -- a real App Store Connect value missing from the @expo/apple-utils enum
const DEVELOPER_ID_APPLICATION_G2 = "DEVELOPER_ID_APPLICATION_G2" as AppleUtils.CertificateType;

/** The types that are one kind of certificate: what a profile accepts and Apple limits per kind. */
const ASC_TYPES_OF_KIND: Record<AppleCertificateType, readonly AppleUtils.CertificateType[]> = {
  IOS_DISTRIBUTION: [
    AppleUtils.CertificateType.IOS_DISTRIBUTION,
    AppleUtils.CertificateType.DISTRIBUTION,
  ],
  IOS_DEVELOPMENT: [
    AppleUtils.CertificateType.IOS_DEVELOPMENT,
    AppleUtils.CertificateType.DEVELOPMENT,
  ],
  MAC_APP_DEVELOPMENT: [AppleUtils.CertificateType.MAC_APP_DEVELOPMENT],
  MAC_APP_DISTRIBUTION: [AppleUtils.CertificateType.MAC_APP_DISTRIBUTION],
  MAC_INSTALLER_DISTRIBUTION: [AppleUtils.CertificateType.MAC_INSTALLER_DISTRIBUTION],
  DEVELOPER_ID_APPLICATION: [
    DEVELOPER_ID_APPLICATION_G2,
    AppleUtils.CertificateType.DEVELOPER_ID_APPLICATION,
  ],
  DEVELOPER_ID_INSTALLER: [],
};

export const ascCertificateTypesOfKind = (
  certificateType: AppleCertificateType,
): readonly AppleUtils.CertificateType[] => ASC_TYPES_OF_KIND[certificateType];

/**
 * Every App Store Connect type a stored certificate's serial may be found
 * under. An iOS row is searched under both kinds: a certificate whose name was
 * not recognized is stored as distribution whatever it really is.
 */
export const ascCertificateTypes = (
  certificateType: AppleCertificateType,
): readonly AppleUtils.CertificateType[] =>
  certificateType === "IOS_DISTRIBUTION" || certificateType === "IOS_DEVELOPMENT"
    ? [...ASC_TYPES_OF_KIND.IOS_DISTRIBUTION, ...ASC_TYPES_OF_KIND.IOS_DEVELOPMENT]
    : ASC_TYPES_OF_KIND[certificateType];
