import { Effect } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { APPLE_CERTIFICATE_TYPE_LABELS } from "../lib/apple-certificate-type";
import { isoDate } from "../lib/credential-choices";
import { CertificateLimitError } from "../lib/credentials-generator";
import {
  generateAndUploadDistributionCertificate,
  listDistributionCerts,
  revokeDistributionCert,
} from "../lib/credentials-generator-apple";
import { printHuman } from "../lib/output";
import { promptMultiSelect } from "../lib/prompts";

import type { GenerateCertificateInput } from "../lib/credentials-generator-apple";
import type { ApiClient } from "../services/api-client";

/** Let the user free a slot when Apple refuses another certificate of this kind. */
const revokeToMakeRoom = ({ context, certificateType }: GenerateCertificateInput) =>
  Effect.gen(function* () {
    yield* printHuman("");
    yield* printHuman(
      `Apple reports the limit for ${APPLE_CERTIFICATE_TYPE_LABELS[certificateType]} certificates was hit.`,
    );
    const certs = yield* listDistributionCerts(context, certificateType);
    if (certs.length === 0) {
      return yield* new CertificateLimitError({
        message:
          "Apple says the certificate limit is hit but no existing certificates were returned. Try again later or check the Apple Developer portal.",
      });
    }
    const toRevoke = yield* promptMultiSelect<string>(
      "Select one or more certificates to revoke before retrying",
      certs.map((entry) => ({
        value: entry.developerPortalIdentifier,
        // The type is shown because Apple counts the iOS-only and the universal
        // certificates apart: revoking the other one may not free a slot.
        label: `${entry.serialNumber.slice(0, 12)}… (${[entry.displayName, entry.certificateType, `exp ${isoDate(entry.expirationDate)}`].filter((part) => part.length > 0).join(", ")})`,
      })),
      { required: true },
    );
    yield* Effect.forEach(toRevoke, (id) => revokeDistributionCert(context, id), {
      concurrency: "unbounded",
    });
    yield* printHuman(`Revoked ${toRevoke.length} certificate(s); retrying generation...`);
    return undefined;
  });

/**
 * Issue a certificate and store it, offering to revoke existing ones when Apple's
 * limit is hit. `context` decides how Apple is reached (ASC API key or Apple ID).
 */
export const issueCertificate = (
  api: ApiClient,
  context: RequestContext,
  certificateType: GenerateCertificateInput["certificateType"],
) => {
  const input = { context, certificateType };
  const generate = generateAndUploadDistributionCertificate(api, input);
  return generate.pipe(
    Effect.catchTag("CertificateLimitError", () =>
      revokeToMakeRoom(input).pipe(Effect.andThen(generate)),
    ),
  );
};
