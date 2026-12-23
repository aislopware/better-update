/* eslint-disable typescript/no-unsafe-argument, typescript/no-unsafe-type-assertion -- @expo/pkcs12 exports declare node-forge cert shapes as `any`; this file is the narrowing boundary that produces the typed P12Info for the rest of the CLI */

import { getFormattedSerialNumber, getX509Certificate, parsePKCS12 } from "@expo/pkcs12";
import { Effect } from "effect";

import { readDeveloperIdIdentifier, subjectText } from "./apple-cert-subject";
import { certificateTypeFromCommonName } from "./apple-certificate-type";
import { CredentialValidationError } from "./exit-codes";

import type { AppleCertificateType } from "./apple-certificate-type";

export interface P12Info {
  readonly serialNumber: string;
  readonly validFrom: Date | undefined;
  readonly expiresAt: Date | undefined;
  readonly subject: string;
  readonly issuerCN: string | undefined;
  /** Issuer OU — `G2` marks the current Developer ID intermediate. */
  readonly issuerOrgUnit: string | undefined;
  readonly signingIdentity: string;
  readonly teamId: string | undefined;
  /** Which kind of Apple certificate this is, read off the common name. */
  readonly certificateType: AppleCertificateType;
  /**
   * The `UID` subject field, which only a Developer ID certificate carries.
   * Read here as well as in the generate path so an uploaded Developer ID
   * `.p12` records the same identifier a generated one does.
   */
  readonly developerIdIdentifier: string | undefined;
}

const APPLE_TEAM_ID_RE = /^[A-Z0-9]{10}$/u;

const extractTeamId = (params: {
  readonly signingIdentity: string;
  readonly orgUnit: string | undefined;
}): string | undefined => {
  if (params.orgUnit && APPLE_TEAM_ID_RE.test(params.orgUnit)) {
    return params.orgUnit;
  }
  const parenMatch = /\((?<team>[A-Z0-9]{10})\)\s*$/u.exec(params.signingIdentity);
  return parenMatch?.[1];
};

/**
 * Parse a PKCS#12 (.p12) buffer and extract certificate metadata.
 */
export const inspectP12 = (params: {
  readonly data: Buffer;
  readonly password: string;
}): Effect.Effect<P12Info, CredentialValidationError> =>
  Effect.try({
    try: () => {
      const p12 = parsePKCS12(params.data, params.password);
      const cert = getX509Certificate(p12);

      const serialNumber = getFormattedSerialNumber(cert) ?? "unknown";

      const validFrom =
        cert.validity.notBefore instanceof Date ? cert.validity.notBefore : undefined;
      const expiresAt = cert.validity.notAfter instanceof Date ? cert.validity.notAfter : undefined;

      const attrs = cert.subject.attributes as readonly {
        shortName?: string | undefined;
        name?: string | undefined;
        type?: string | undefined;
        value: unknown;
        valueTagClass?: unknown;
      }[];
      const subjectParts: string[] = attrs.map((attr) => {
        const label = attr.shortName ?? attr.name ?? "(unknown)";
        return `${label}=${subjectText(attr) ?? String(attr.value)}`;
      });
      const subject = subjectParts.join(", ");

      const issuerCN = subjectText(cert.issuer.getField("CN"));
      const issuerOrgUnit = subjectText(cert.issuer.getField("OU"));

      // Signing identity = Common Name from subject, e.g. "Apple Distribution: Name (TEAMID)"
      const cn = subjectText(cert.subject.getField("CN"));
      const signingIdentity = cn ?? subject;
      const orgUnit = subjectText(cert.subject.getField("OU"));

      const teamId = extractTeamId({ signingIdentity, orgUnit });

      const developerIdIdentifier = readDeveloperIdIdentifier(attrs);

      return {
        serialNumber,
        validFrom,
        expiresAt,
        subject,
        issuerCN,
        issuerOrgUnit,
        signingIdentity,
        teamId,
        certificateType: certificateTypeFromCommonName(cn),
        developerIdIdentifier,
      };
    },
    catch: (error) =>
      new CredentialValidationError({
        message: `Failed to parse P12 certificate: ${error instanceof Error ? error.message : String(error)}`,
      }),
  });
