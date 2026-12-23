/**
 * Revoking an Apple certificate behind a stored row, and the rule every
 * revocation shares: "Apple does not list it" proves a credential is gone only
 * when the team that was asked is the credential's own. On any other team it
 * means nothing, and deleting the stored copy would lose the only private key
 * of a credential that is still live.
 */
// @expo/apple-utils is ncc-bundled CJS; the entity managers are read off the default import.
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import { ascCertificateTypes } from "./apple-asc-certificate-types";
import { buildTokenRequestContext } from "./apple-asc-connect";
import { normalizeAppleSerial } from "./apple-cert-to-p12";
import { APPLE_CERTIFICATE_TYPE_LABELS } from "./apple-certificate-type";
import { applePortalTeamId } from "./apple-team-identifier";
import { fetchAscCredentials } from "./asc-credentials";
import { makeAppleTeamLabeler } from "./credential-choices";
import { AppleIdGenerateFailedError, wrap } from "./credentials-generator-apple";

import type { ApiClient } from "../services/api-client";

const KEPT = "Nothing was changed, and the stored copy was kept.";

const REMOVE_ANYWAY = "To drop only the stored copy, use `better-update credentials remove`.";

/**
 * Fail unless the Apple ID session is on the team a stored credential belongs
 * to. Call it when Apple did not list the credential, before treating that as
 * "already revoked".
 */
export const requireSessionOnTeam = (
  api: ApiClient,
  params: {
    readonly context: AppleUtils.RequestContext;
    /** Names the credential in the error, e.g. `Push key ABC123DEFG`. */
    readonly credential: string;
    readonly teamRowId: string | null | undefined;
  },
) =>
  Effect.gen(function* () {
    const ownTeam = yield* applePortalTeamId(api, params.teamRowId);
    if (ownTeam !== undefined && ownTeam === params.context.teamId) {
      return undefined;
    }
    const signedIn = `the Apple ID session is on team ${params.context.teamId ?? "unknown"}, which does not list it`;
    return yield* new AppleIdGenerateFailedError({
      step: "match-apple-team",
      message:
        ownTeam === undefined
          ? `${params.credential} has no known Apple team, and ${signedIn}. ${KEPT} Sign in to its team and retry. ${REMOVE_ANYWAY}`
          : `${params.credential} belongs to Apple team ${ownTeam}, but ${signedIn}. ${KEPT} Pick team ${ownTeam} (or switch account with \`better-update apple accounts switch\`) and retry. ${REMOVE_ANYWAY}`,
    });
  });

/**
 * Fail when the server would refuse to delete the stored copy of a credential
 * shared with all projects. Call it before revoking on Apple: that cannot be
 * undone, and the refusal would come after it.
 */
export const requireDeletableStoredCopy = (
  api: ApiClient,
  params: {
    /** Names the credential in the error, e.g. `Push key ABC123DEFG`. */
    readonly credential: string;
    /** Only an ASC API key carries it; other credentials are shared through their team. */
    readonly boundToAllProjects?: boolean;
    readonly teamRowId: string | null | undefined;
    readonly keepLocal: boolean | undefined;
  },
) =>
  Effect.gen(function* () {
    if (params.keepLocal === true) {
      return undefined;
    }
    const isShared =
      params.boundToAllProjects ??
      (yield* api.appleTeams.list()).items.some(
        (team) => team.id === params.teamRowId && team.boundToAllProjects,
      );
    if (!isShared) {
      return undefined;
    }
    // Held by org admins, the owner and superadmins: those the server lets delete it.
    const { canManageOrgSettings } = yield* api.me.get();
    if (canManageOrgSettings) {
      return undefined;
    }
    return yield* new AppleIdGenerateFailedError({
      step: "check-stored-copy",
      message: `${params.credential} is shared with all projects, so only an org admin can delete the stored copy. ${KEPT} Ask an org admin to revoke it, or keep the stored copy (\`--keep-local\`) to revoke it only on Apple.`,
    });
  });

export interface RevokeLocalDistributionCertificateInput {
  readonly ascApiKeyId: string;
  readonly distributionCertificateId: string;
  readonly keepLocal?: boolean;
}

export interface RevokeLocalDistributionCertificateResult {
  readonly localId: string;
  readonly serialNumber: string;
  readonly revokedOnApple: boolean;
  readonly deletedLocally: boolean;
}

/**
 * Revoke the certificate behind a stored row: match it on Apple by serial
 * (within the lists its stored type can live in), delete it there, and
 * optionally delete the local row. Builds a headless Token context from the ASC
 * key, which must be able to answer for the certificate's team.
 */
export const revokeLocalDistributionCertificate = (
  api: ApiClient,
  input: RevokeLocalDistributionCertificateInput,
) =>
  Effect.gen(function* () {
    const [certs, keys] = yield* Effect.all(
      [api.appleDistributionCertificates.list(), api.ascApiKeys.list()],
      { concurrency: 2 },
    );
    const local = certs.items.find((entry) => entry.id === input.distributionCertificateId);
    if (local === undefined) {
      return yield* new AppleIdGenerateFailedError({
        step: "load-distribution-certificate",
        message: `Distribution certificate ${input.distributionCertificateId} not found on this account`,
      });
    }

    yield* requireDeletableStoredCopy(api, {
      credential: `Certificate ${local.serialNumber}`,
      teamRowId: local.appleTeamId,
      keepLocal: input.keepLocal,
    });

    const certificateTypes = ascCertificateTypes(local.certificateType);
    if (certificateTypes.length === 0) {
      return yield* new AppleIdGenerateFailedError({
        step: "match-apple-certificate",
        message: `App Store Connect does not list ${APPLE_CERTIFICATE_TYPE_LABELS[local.certificateType]} certificates, so certificate ${local.serialNumber} can only be revoked at https://developer.apple.com/account/resources/certificates/list. ${KEPT} ${REMOVE_ANYWAY}`,
      });
    }

    const keyTeam = keys.items.find((key) => key.id === input.ascApiKeyId)?.appleTeamId;
    if (typeof keyTeam === "string" && keyTeam !== local.appleTeamId) {
      const teamLabel = makeAppleTeamLabeler((yield* api.appleTeams.list()).items);
      return yield* new AppleIdGenerateFailedError({
        step: "match-apple-team",
        message: `Certificate ${local.serialNumber} belongs to Apple team ${teamLabel(local.appleTeamId)}, but ASC API key ${input.ascApiKeyId} belongs to ${teamLabel(keyTeam)}. ${KEPT} Retry with a key of the certificate's team.`,
      });
    }

    const ctx = buildTokenRequestContext(yield* fetchAscCredentials(api, input.ascApiKeyId));
    const targetSerial = normalizeAppleSerial(local.serialNumber);
    const matching = yield* Effect.forEach(
      certificateTypes,
      (certificateType) =>
        wrap("apple-list-certificates", async () =>
          AppleUtils.Certificate.getAsync(ctx, { query: { filter: { certificateType } } }),
        ),
      { concurrency: 2 },
    );
    const ascMatch = matching
      .flat()
      .find((entry) => normalizeAppleSerial(entry.attributes.serialNumber) === targetSerial);

    if (ascMatch !== undefined) {
      yield* wrap("apple-revoke-certificate", async () =>
        AppleUtils.Certificate.deleteAsync(ctx, { id: ascMatch.id }),
      );
    } else if (keyTeam === null) {
      return yield* new AppleIdGenerateFailedError({
        step: "match-apple-team",
        message: `Certificate ${local.serialNumber} is not listed for ASC API key ${input.ascApiKeyId}, and the key has no known Apple team, so the certificate may still be valid on its own team. ${KEPT} Retry with a key of the certificate's team. ${REMOVE_ANYWAY}`,
      });
    }

    const deletedLocally = input.keepLocal !== true;
    if (deletedLocally) {
      yield* api.appleDistributionCertificates.delete({
        params: { id: input.distributionCertificateId },
      });
    }

    return {
      localId: input.distributionCertificateId,
      serialNumber: local.serialNumber,
      revokedOnApple: ascMatch !== undefined,
      deletedLocally,
    } satisfies RevokeLocalDistributionCertificateResult;
  });
