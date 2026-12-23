import { toOptional } from "@better-update/type-guards";

import type {
  AndroidUploadKeystore,
  AppleCertificateType,
  AppleDistributionCertificate,
  AppleProvisioningProfile,
  ApplePushKey,
  AppleTeam,
  AscApiKey,
} from "@better-update/api";

import { isMacosCertificateType } from "./apple-certificate-type";

/** A `promptSelect` option enriched with a secondary `hint` line. */
export interface CredentialChoice {
  readonly value: string;
  readonly label: string;
  readonly hint?: string;
}

/** ISO timestamp → `YYYY-MM-DD` for compact, scannable labels. */
export const isoDate = (value: string): string => value.slice(0, 10);

/**
 * Credentials store the internal team UUID, which is meaningless to read. Build a
 * resolver from `appleTeams.list()` that maps it to the team name (falling back to
 * the 10-char portal identifier, then the raw id if the team isn't in the list).
 */
export const makeAppleTeamLabeler = (
  teams: readonly AppleTeam[],
): ((internalTeamId: string) => string) => {
  const byId = new Map(teams.map((team) => [team.id, team.name ?? team.appleTeamId] as const));
  return (internalTeamId) => byId.get(internalTeamId) ?? internalTeamId;
};

/**
 * Aliases collide across white-label apps (many keystores share one alias), so
 * lead with the user-supplied name when present and keep the alias alongside it;
 * surface the type + creation date in the label and the SHA-1 fingerprint (which
 * matches the Play Console upload key) on the active-row hint.
 */
export const keystoreChoice = (item: AndroidUploadKeystore): CredentialChoice => {
  const details = [item.keystoreType, `created ${isoDate(item.createdAt)}`].filter(
    (part): part is string => part !== null,
  );
  const title = item.name ? `${item.name} (alias ${item.keyAlias})` : item.keyAlias;
  return {
    value: item.id,
    label: `${title} (${details.join(", ")})`,
    hint: item.sha1Fingerprint ? `SHA-1 ${item.sha1Fingerprint}` : `id ${item.id.slice(0, 8)}…`,
  };
};

/**
 * Push keys share a team, so include the creation date to tell siblings apart.
 * Pass a `teamLabel` (see {@link makeAppleTeamLabeler}) to show the team name
 * instead of the internal UUID.
 */
export const pushKeyChoice = (
  key: ApplePushKey,
  teamLabel: string = key.appleTeamId,
): CredentialChoice => ({
  value: key.id,
  label: `${key.keyId} (team ${teamLabel}, added ${isoDate(key.createdAt)})`,
});

/**
 * ASC keys are org-wide while a submission must use the target app's Apple
 * team, so lead with the team to make a wrong-team pick obvious. Pass a
 * `teamLabel` (see {@link makeAppleTeamLabeler}) to show the team name instead
 * of the internal UUID; team-less keys read "no team".
 */
export const ascApiKeyChoice = (
  key: AscApiKey,
  teamLabel: string | undefined = toOptional(key.appleTeamId),
): CredentialChoice => ({
  value: key.id,
  label: `${key.name} (${key.keyId}, ${teamLabel === undefined ? "no team" : `team ${teamLabel}`})`,
});

/**
 * Drop the macOS certificates (Developer ID, Mac App Store) from a certificate
 * list. They live in the same list as the iOS ones — one endpoint, one table
 * (mig 0101) — so every iOS picker and iOS binding has to narrow first, or it
 * offers certificates no iOS build can sign with.
 */
export const iosCertificatesOnly = <T extends { readonly certificateType: AppleCertificateType }>(
  items: readonly T[],
): readonly T[] => items.filter((cert) => !isMacosCertificateType(cert.certificateType));

/**
 * Drop the macOS profiles (Developer ID). A macOS build stores its profile in the same
 * list, and no iOS build can sign with one.
 */
export const iosProfilesOnly = <T extends Pick<AppleProvisioningProfile, "distributionType">>(
  items: readonly T[],
): readonly T[] => items.filter((profile) => profile.distributionType !== "DEVELOPER_ID");

/**
 * Surface the expiry so an expired certificate is obvious before it's picked.
 * Pass a `teamLabel` (see {@link makeAppleTeamLabeler}) to show the team name
 * instead of the internal UUID.
 */
export const distributionCertChoice = (
  cert: AppleDistributionCertificate,
  teamLabel: string = cert.appleTeamId,
): CredentialChoice => ({
  value: cert.id,
  label: `${cert.serialNumber.slice(0, 12)}… (team ${teamLabel}, exp ${isoDate(cert.validUntil)})`,
});
