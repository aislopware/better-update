import { Effect, Ref } from "effect";

import { iosCertificateNoun, iosCertificateTypeFor } from "../lib/apple-certificate-type";
import { distributionCertChoice, makeAppleTeamLabeler } from "../lib/credential-choices";
import { IOS_DISTRIBUTION_TO_TYPE } from "../lib/credentials-downloader";
import {
  ascKeyRequestContext,
  generateAndUploadProvisioningProfile,
} from "../lib/credentials-generator-apple";
import { MissingCredentialsError } from "../lib/exit-codes";
import { upsertIosBundleConfiguration } from "../lib/ios-bundle-config-upsert";
import {
  iosCertificatesOfKind,
  printHiddenDevelopmentCertificateHint,
} from "../lib/ios-certificates-of-kind";
import { printHuman } from "../lib/output";
import { promptConfirm, promptSelect } from "../lib/prompts";
import { isProfileUsable } from "../lib/provisioning-profile-expiry";
import { createAscKeyViaLogin } from "./asc-key-resolve";
import { issueCertificate } from "./certificate-issue";

import type { IosCertificateType } from "../lib/apple-certificate-type";
import type { IosDistribution } from "../lib/build-profile";
import type { ApiClient } from "../services/api-client";

export interface IosSetupInput {
  readonly projectId: string;
  readonly bundleIdentifier: string;
  readonly distribution: IosDistribution;
  /** The bundle is an App Clip, whose App ID has to exist already. */
  readonly appClip?: boolean | undefined;
}

export type DistributionTypeValue =
  (typeof IOS_DISTRIBUTION_TO_TYPE)[keyof typeof IOS_DISTRIBUTION_TO_TYPE];

export interface IosSetupContext {
  readonly certId: string;
  readonly cert: { readonly appleTeamId: string };
  readonly ascKeyId: string;
  readonly distributionType: DistributionTypeValue;
}

export interface IosCertificateRequest {
  /** What the profile about to use the certificate needs (`iosCertificateTypeFor`). */
  readonly certificateType: IosCertificateType;
  /**
   * Internal id of the only Apple team that will do: that of the bundle
   * configuration being changed. Omit when any team is fine.
   */
  readonly appleTeamId?: string;
}

const generateIosCertInteractive = (api: ApiClient, request: IosCertificateRequest) =>
  Effect.gen(function* () {
    const ascKeys = yield* api.ascApiKeys.list();
    const teamAscKeys = ascKeys.items.filter(
      (key) =>
        key.appleTeamId !== null &&
        (request.appleTeamId === undefined || key.appleTeamId === request.appleTeamId),
    );
    if (teamAscKeys.length === 0) {
      return yield* new MissingCredentialsError({
        message:
          request.appleTeamId === undefined
            ? "No ASC API key linked to an Apple team in this organization."
            : "No ASC API key linked to the Apple team of this bundle configuration.",
        hint: "Create one with `credentials generate asc-key`, or import a .p8 with `credentials upload-asc-key --apple-team-identifier <team id>`, then retry. A key stored without its Team ID cannot issue certificates.",
      });
    }
    const ascKeyId = yield* promptSelect<string>(
      "Select an ASC API key to issue the certificate against",
      teamAscKeys.map((key) => ({ value: key.id, label: `${key.name} (${key.keyId})` })),
    );
    yield* printHuman(`Requesting a ${iosCertificateNoun(request.certificateType)} from Apple...`);
    const context = yield* ascKeyRequestContext(api, ascKeyId);
    return yield* issueCertificate(api, context, request.certificateType);
  });

const GENERATE_NEW = "__generate__";

const chooseIosCertificateId = (api: ApiClient, request: IosCertificateRequest) =>
  Effect.gen(function* () {
    const noun = iosCertificateNoun(request.certificateType);
    const { items } = yield* api.appleDistributionCertificates.list();
    const { matching: certs, mayHideDevelopment } = yield* iosCertificatesOfKind(
      api,
      items.filter(
        (cert) => request.appleTeamId === undefined || cert.appleTeamId === request.appleTeamId,
      ),
      request.certificateType,
    );
    if (certs.length === 0) {
      yield* printHuman(
        `No ${noun} found in this organization${request.appleTeamId === undefined ? "" : " for this bundle's Apple team"}.`,
      );
      if (mayHideDevelopment) {
        yield* printHiddenDevelopmentCertificateHint;
      }
      const choice = yield* promptSelect<"generate" | "abort">("How would you like to proceed?", [
        { value: "generate", label: `Generate a new ${noun}` },
        { value: "abort", label: "Abort — I'll upload one manually" },
      ]);
      if (choice === "abort") {
        return yield* new MissingCredentialsError({
          message: `Aborted — no ${noun} available.`,
          hint: `Run \`better-update credentials generate distribution-certificate --type ${request.certificateType === "IOS_DEVELOPMENT" ? "development" : "distribution"} --asc-key-id <id>\` or upload via the dashboard.`,
        });
      }
      return (yield* generateIosCertInteractive(api, request)).id;
    }
    const teamLabel = makeAppleTeamLabeler((yield* api.appleTeams.list()).items);
    const choice = yield* promptSelect<string>(`Select a ${noun} (or 'generate' for a fresh one)`, [
      { value: GENERATE_NEW, label: `Generate a new ${noun}` },
      ...certs.map((cert) => distributionCertChoice(cert, teamLabel(cert.appleTeamId))),
    ]);
    return choice === GENERATE_NEW ? (yield* generateIosCertInteractive(api, request)).id : choice;
  });

export const pickIosCertificate = (api: ApiClient, request: IosCertificateRequest) =>
  Effect.gen(function* () {
    const chosenId = yield* chooseIosCertificateId(api, request);
    const refreshed = yield* api.appleDistributionCertificates.list();
    const cert = refreshed.items.find((entry) => entry.id === chosenId);
    if (cert === undefined) {
      return yield* new MissingCredentialsError({
        message: "Selected certificate not found after generation.",
        hint: "Retry.",
      });
    }
    // The server accepts a certificate of another team on update, and then every
    // build with this configuration fails.
    if (request.appleTeamId !== undefined && cert.appleTeamId !== request.appleTeamId) {
      return yield* new MissingCredentialsError({
        message:
          "The certificate belongs to a different Apple team than this bundle configuration.",
        hint: "Delete the existing bundle configuration via the dashboard before retrying with a different team.",
      });
    }
    return { certId: chosenId, cert };
  });

export const pickIosAscKey = (api: ApiClient, appleTeamId: string) =>
  Effect.gen(function* () {
    const ascKeys = yield* api.ascApiKeys.list();
    const teamAscKeys = ascKeys.items.filter(
      (key) => key.appleTeamId !== null && key.appleTeamId === appleTeamId,
    );
    if (teamAscKeys.length === 0) {
      // Not a dead end: the team just doesn't have a key yet — offer to mint one
      // from an Apple ID login instead of aborting the wizard.
      const created = yield* createAscKeyViaLogin(
        api,
        `No ASC API key stored for this Apple team. Create one now from your Apple ID?`,
      ).pipe(Effect.orElseSucceed(() => null));
      if (created !== null) {
        // The login may have targeted another team; only accept a key that
        // actually landed on the one this wizard is configuring.
        const refreshed = yield* api.ascApiKeys.list();
        const onTeam = refreshed.items.some(
          (key) => key.id === created.id && key.appleTeamId === appleTeamId,
        );
        if (onTeam) {
          return created.id;
        }
        yield* printHuman(
          `The created key ${created.keyId} belongs to a different Apple team than this certificate.`,
        );
      }
      const teamLabel = makeAppleTeamLabeler((yield* api.appleTeams.list()).items);
      return yield* new MissingCredentialsError({
        message: `No ASC API key linked to Apple team ${teamLabel(appleTeamId)}.`,
        hint: "Create one with `credentials generate asc-key`, or import an existing .p8 with `credentials upload-asc-key --apple-team-identifier <team id>`, then retry.",
      });
    }
    return yield* promptSelect<string>(
      "Select an ASC API key",
      teamAscKeys.map((key) => ({ value: key.id, label: `${key.name} (${key.keyId})` })),
    );
  });

const generateProvisioningProfileForBundle = (
  api: ApiClient,
  input: IosSetupInput,
  ctx: IosSetupContext,
) =>
  Effect.gen(function* () {
    yield* printHuman("Generating provisioning profile via App Store Connect API...");
    const context = yield* ascKeyRequestContext(api, ctx.ascKeyId);
    const generated = yield* generateAndUploadProvisioningProfile(api, {
      context,
      distributionCertificateId: ctx.certId,
      bundleIdentifier: input.bundleIdentifier,
      distributionType: ctx.distributionType,
      appClip: input.appClip,
    });
    return generated.id;
  });

/**
 * A provisioning profile for the certificate in `ctx`: a stored one, or a new
 * one from Apple. Stored profiles issued for another certificate, or about to
 * expire, are left out: the server would bind them, and the build would only
 * fail at signing. An uploaded profile records no certificate, so it is offered
 * but not suggested.
 */
export const resolveIosProfileId = (api: ApiClient, input: IosSetupInput, ctx: IosSetupContext) =>
  Effect.gen(function* () {
    const { items } = yield* api.appleProvisioningProfiles.list({
      query: {
        bundleIdentifier: input.bundleIdentifier,
        distributionType: ctx.distributionType,
      },
    });
    const usable = items.filter(
      (profile) =>
        profile.appleTeamId === ctx.cert.appleTeamId && isProfileUsable(profile.validUntil),
    );
    const matching = usable.filter(
      (profile) => profile.appleDistributionCertificateId === ctx.certId,
    );
    const unknown = usable.filter((profile) => profile.appleDistributionCertificateId === null);
    if (matching.length === 0 && unknown.length === 0) {
      return yield* generateProvisioningProfileForBundle(api, input, ctx);
    }
    const useExisting = yield* promptConfirm(
      `Reuse an existing ${input.distribution} profile for ${input.bundleIdentifier}?`,
      { initialValue: matching.length > 0 },
    );
    if (!useExisting) {
      return yield* generateProvisioningProfileForBundle(api, input, ctx);
    }
    return yield* promptSelect<string>(
      "Select a provisioning profile",
      [...matching, ...unknown].map((profile) => {
        const name = profile.profileName ?? profile.developerPortalIdentifier ?? profile.id;
        return {
          value: profile.id,
          label:
            profile.appleDistributionCertificateId === null
              ? `${name} (uploaded, certificate unknown)`
              : name,
        };
      }),
    );
  });

/**
 * Certificate + ASC key answers from a previous target, reused across a
 * multi-target setup loop — both are shared org-wide, so re-asking per bundle
 * only repeats the same picks.
 */
export interface AscSetupReuse {
  readonly certId: string;
  readonly appleTeamId: string;
  readonly ascKeyId: string;
}

export const setupIosViaAscKey = (
  api: ApiClient,
  input: IosSetupInput,
  reuse?: Ref.Ref<AscSetupReuse | null>,
) =>
  Effect.gen(function* () {
    const distributionType = IOS_DISTRIBUTION_TO_TYPE[input.distribution];
    const cached = reuse === undefined ? null : yield* Ref.get(reuse);
    if (cached !== null) {
      yield* printHuman("Reusing the certificate and ASC API key picked for the previous target.");
    }
    const picked =
      cached ??
      (yield* Effect.gen(function* () {
        const { certId, cert } = yield* pickIosCertificate(api, {
          certificateType: iosCertificateTypeFor(distributionType),
        });
        const ascKeyId = yield* pickIosAscKey(api, cert.appleTeamId);
        return { certId, appleTeamId: cert.appleTeamId, ascKeyId } satisfies AscSetupReuse;
      }));
    if (reuse !== undefined) {
      yield* Ref.set(reuse, picked);
    }
    const ctx: IosSetupContext = {
      certId: picked.certId,
      cert: { appleTeamId: picked.appleTeamId },
      ascKeyId: picked.ascKeyId,
      distributionType,
    };
    const profileId = yield* resolveIosProfileId(api, input, ctx);

    yield* upsertIosBundleConfiguration(api, {
      projectId: input.projectId,
      bundleIdentifier: input.bundleIdentifier,
      distributionType,
      appleTeamId: picked.appleTeamId,
      appleDistributionCertificateId: picked.certId,
      appleProvisioningProfileId: profileId,
      ascApiKeyId: picked.ascKeyId,
    });
    return undefined;
  });
