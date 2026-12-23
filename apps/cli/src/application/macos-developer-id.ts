/**
 * Developer ID Application certificate resolution for `macos sign`: pick the
 * stored cert (flag › lone match › interactive picker), then download + decrypt
 * its `.p12` locally. Candidates are the rows whose stored `certificateType` is
 * `DEVELOPER_ID_APPLICATION` (mig 0101) — before that column existed this had
 * to guess from a non-null `developerIdIdentifier`, which missed every
 * certificate uploaded rather than generated.
 */
import { fromBase64 } from "@better-update/encoding";
import { Clock, Effect } from "effect";

import { makeAppleTeamLabeler } from "../lib/credential-choices";
import { requireSecretString } from "../lib/credential-secret";
import { CredentialValidationError, IdentityError } from "../lib/exit-codes";
import { InteractiveMode } from "../lib/interactive-mode";
import { printHuman } from "../lib/output";
import { promptSelect } from "../lib/prompts";
import { openFromDownload, openVaultSessionInteractive } from "./credential-cipher";

import type { ApiClient } from "../services/api-client";

/** The two Developer ID kinds: one signs code and DMGs, the other signs pkgs. */
export type DeveloperIdKind = "DEVELOPER_ID_APPLICATION" | "DEVELOPER_ID_INSTALLER";

const KIND_LABEL: Readonly<Record<DeveloperIdKind, string>> = {
  DEVELOPER_ID_APPLICATION: "Developer ID Application",
  DEVELOPER_ID_INSTALLER: "Developer ID Installer",
};

const UPLOAD_HINT =
  "upload an exported .p12 with `better-update credentials upload --platform macos --type macos-certificate`";

const MISSING_HINT: Readonly<Record<DeveloperIdKind, string>> = {
  DEVELOPER_ID_APPLICATION: `Create one with \`better-update credentials generate distribution-certificate --type developer-id\` (Apple only issues these to the team's Account Holder), or ${UPLOAD_HINT}.`,
  // App Store Connect has no API certificate type for Developer ID Installer.
  DEVELOPER_ID_INSTALLER: `Apple's API cannot issue these: have the Account Holder create one in the developer portal, then ${UPLOAD_HINT}.`,
};

/** What names one of several certificates: the eas.json field for `build`, the flags elsewhere. */
const CHOICE_HINT: Readonly<Record<DeveloperIdKind, string>> = {
  DEVELOPER_ID_APPLICATION:
    'Set "macos.certificateId" in eas.json (`build`), or pass --certificate-id (`macos sign`, `macos package`).',
  DEVELOPER_ID_INSTALLER:
    'Set "macos.installerCertificateId" in eas.json (`build`), or pass --installer-certificate-id (`macos package`).',
};

/**
 * Resolve which stored Developer ID certificate to sign with: the given id
 * (`--certificate-id`, or `macos.certificateId` in eas.json) wins; a lone valid
 * cert is used with a printed note; more than one opens a team-labeled picker,
 * or fails listing the ids when nobody can answer it. An expired certificate is
 * never used: codesign refuses it, after the whole build.
 *
 * The id is checked against the same candidate set rather than trusted: one
 * copied out of `credentials list` can just as easily be an App Store
 * certificate, and codesign's complaint about it names neither the flag nor the
 * certificate kind.
 */
export const resolveDeveloperIdCertificateId = (
  api: ApiClient,
  flagCertId: string | undefined,
  kind: DeveloperIdKind = "DEVELOPER_ID_APPLICATION",
) =>
  Effect.gen(function* () {
    const listing = yield* api.appleDistributionCertificates.list();
    const stored = listing.items.filter((cert) => cert.certificateType === kind);
    const now = yield* Clock.currentTimeMillis;
    // A date that does not parse says nothing; let codesign be the judge.
    const isExpired = (cert: (typeof stored)[number]) => Date.parse(cert.validUntil) <= now;
    if (flagCertId !== undefined && flagCertId.length > 0) {
      const flagged = listing.items.find((cert) => cert.id === flagCertId);
      if (flagged?.certificateType !== kind) {
        return yield* new CredentialValidationError({
          message:
            flagged === undefined
              ? `Certificate ${flagCertId} is not stored for this organization.`
              : `Certificate ${flagCertId} is a ${flagged.certificateType} certificate, not a ${KIND_LABEL[kind]} certificate.`,
        });
      }
      if (isExpired(flagged)) {
        return yield* new CredentialValidationError({
          message: `${KIND_LABEL[kind]} certificate ${flagCertId} expired on ${flagged.validUntil.slice(0, 10)}; choose another. ${MISSING_HINT[kind]}`,
        });
      }
      return flagged.id;
    }
    const candidates = stored.filter((cert) => !isExpired(cert));
    if (candidates.length === 0) {
      return yield* new CredentialValidationError({
        message:
          stored.length === 0
            ? `No ${KIND_LABEL[kind]} certificate stored for this organization. ${MISSING_HINT[kind]}`
            : `Every stored ${KIND_LABEL[kind]} certificate has expired (${stored.map((cert) => `${cert.id} on ${cert.validUntil.slice(0, 10)}`).join(", ")}). ${MISSING_HINT[kind]}`,
      });
    }
    const teamLabel = makeAppleTeamLabeler((yield* api.appleTeams.list()).items);
    const label = (cert: (typeof candidates)[number]): string =>
      `${cert.developerIdIdentifier ?? cert.serialNumber} — ${teamLabel(cert.appleTeamId)}, serial ${cert.serialNumber.slice(0, 12)}…, valid until ${cert.validUntil.slice(0, 10)}`;
    const [lone] = candidates;
    if (candidates.length === 1 && lone !== undefined) {
      yield* printHuman(`Using stored ${KIND_LABEL[kind]} certificate: ${label(lone)}`);
      return lone.id;
    }
    if (!(yield* InteractiveMode).allow) {
      return yield* new CredentialValidationError({
        message: `Several valid ${KIND_LABEL[kind]} certificates are stored, and this run cannot ask which to use. ${CHOICE_HINT[kind]}\n${candidates.map((cert) => `  - ${cert.id}: ${label(cert)}`).join("\n")}`,
      });
    }
    return yield* promptSelect<string>(
      `Which ${KIND_LABEL[kind]} certificate should sign this?`,
      candidates.map((cert) => ({ value: cert.id, label: label(cert) })),
    );
  });

export interface DeveloperIdP12 {
  readonly p12Bytes: Uint8Array;
  readonly p12Password: string;
  readonly serialNumber: string;
  readonly appleTeamIdentifier: string;
}

/**
 * Download the certificate's encrypted envelope and decrypt the `.p12` + its
 * password locally (the server is zero-knowledge for vault credentials).
 */
export const fetchDeveloperIdP12 = (api: ApiClient, certificateId: string) =>
  Effect.gen(function* () {
    const data = yield* api.appleDistributionCertificates.download({
      params: { id: certificateId },
    });
    const session = yield* openVaultSessionInteractive(api);
    const secret = yield* openFromDownload({
      session,
      credentialType: "distribution-certificate",
      downloaded: data,
    });
    const secretField = (key: string) =>
      requireSecretString(
        secret,
        key,
        (field) =>
          new IdentityError({
            message: `Decrypted distribution certificate is missing the "${field}" field.`,
          }),
      );
    const p12Base64 = yield* secretField("p12Base64");
    const p12Password = yield* secretField("p12Password");
    return {
      p12Bytes: fromBase64(p12Base64),
      p12Password,
      serialNumber: data.serialNumber,
      appleTeamIdentifier: data.appleTeamIdentifier,
    } satisfies DeveloperIdP12;
  });
