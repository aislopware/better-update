import { Effect } from "effect";

import type { AppleDistributionCertificate } from "@better-update/api";

import { printHuman } from "./output";

import type { ApiClient } from "../services/api-client";
import type { IosCertificateType } from "./apple-certificate-type";

/**
 * The certificates of `certificates` that are of the wanted kind.
 *
 * The stored kind alone is not enough: a development certificate stored before
 * the kind was recorded, or by a CLI that does not send it, reads as
 * distribution. A stored development profile that names the certificate settles
 * it, because Apple only issues such a profile for a development certificate.
 *
 * `mayHideDevelopment` is set when nothing of the wanted development kind was
 * found, but a certificate stored as distribution might still be one.
 */
export const iosCertificatesOfKind = (
  api: ApiClient,
  certificates: readonly AppleDistributionCertificate[],
  kind: IosCertificateType,
) =>
  Effect.gen(function* () {
    const storedAsDistribution = certificates.filter(
      (cert) => cert.certificateType === "IOS_DISTRIBUTION",
    );
    const profiles =
      storedAsDistribution.length === 0
        ? []
        : (yield* api.appleProvisioningProfiles.list({
            query: { distributionType: "DEVELOPMENT" },
          })).items;
    const provenDevelopment = new Set(
      profiles.map((profile) => profile.appleDistributionCertificateId),
    );
    const kindOf = (cert: AppleDistributionCertificate) =>
      cert.certificateType === "IOS_DISTRIBUTION" && provenDevelopment.has(cert.id)
        ? "IOS_DEVELOPMENT"
        : cert.certificateType;
    const matching = certificates.filter((cert) => kindOf(cert) === kind);
    return {
      matching,
      mayHideDevelopment:
        kind === "IOS_DEVELOPMENT" && matching.length === 0 && storedAsDistribution.length > 0,
    };
  });

/**
 * Said when `mayHideDevelopment` is set. The server keeps one certificate per
 * serial number, so the stored copy has to go before the upload is accepted.
 */
export const printHiddenDevelopmentCertificateHint = printHuman(
  [
    "An older development certificate may be stored as a distribution certificate.",
    "To use one here, keep a copy of its .p12 (`better-update credentials download`), remove it with `better-update credentials remove`, then upload it again.",
    "Removing it unbinds it from every bundle configuration that uses it, so set those up again afterwards.",
  ].join("\n"),
);
