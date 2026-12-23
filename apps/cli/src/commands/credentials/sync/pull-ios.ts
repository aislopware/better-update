import { fromBase64 } from "@better-update/encoding";
import { compact, toOptional } from "@better-update/type-guards";
import { Effect } from "effect";

import type { AppleTeam, IosBundleConfiguration } from "@better-update/api";

import { decryptResolveSecret } from "../../../lib/build-credential-decrypt";
import {
  ascApiKeyChoice,
  distributionCertChoice,
  iosCertificatesOnly,
  iosProfilesOnly,
  makeAppleTeamLabeler,
  pushKeyChoice,
} from "../../../lib/credential-choices";
import { IOS_DISTRIBUTION_TO_TYPE } from "../../../lib/credentials-downloader";
import { CredentialsJsonError } from "../../../lib/exit-codes";
import {
  chooseCandidate,
  distributionFlag,
  iosSigningPairs,
  pickOptionalKey,
  projectCandidates,
  unresolved,
} from "./candidates";
import { pullFailure } from "./helpers";
import { downloadOptionalKey, openSecret, pulledFile } from "./pull-context";

import type { VaultSession } from "../../../application/credential-cipher";
import type { IosCredentialsEntry } from "../../../lib/credentials-json";
import type { ApiClient } from "../../../services/api-client";
import type { IosSigningPair, OptionalKey } from "./candidates";
import type { Pulled, PullContext, Selected } from "./pull-context";

type ResolvedBuildCredentials = Effect.Success<
  ReturnType<ApiClient["buildCredentials"]["resolve"]>
>;
type ResolvedIosCredentials = Extract<ResolvedBuildCredentials, { readonly platform: "ios" }>;

interface IosSelection {
  readonly bundleIdentifier: string;
  readonly distributionType: string;
  readonly certificateId: string;
  readonly profileId: string;
  /** What the project's configuration resolved to; absent for a pair taken from the lists. */
  readonly resolved?: ResolvedIosCredentials;
  readonly pushKeyId: string | undefined;
  readonly ascApiKeyId: string | undefined;
}

type SigningConfiguration = IosBundleConfiguration & {
  readonly appleDistributionCertificateId: string;
  readonly appleProvisioningProfileId: string;
};

const isSigningConfiguration = (config: IosBundleConfiguration): config is SigningConfiguration =>
  config.appleDistributionCertificateId !== null && config.appleProvisioningProfileId !== null;

/** The app's bundle configurations in the project, limited to the profile's distribution type. */
const listConfigurations = (
  ctx: PullContext,
  bundleIdentifier: string | undefined,
  distributionType: string | undefined,
) =>
  ctx.projectId === undefined || bundleIdentifier === undefined
    ? Effect.succeed([])
    : ctx.api.iosBundleConfigurations.list({ params: { projectId: ctx.projectId } }).pipe(
        Effect.map(({ items }) =>
          items.filter(
            (config) =>
              config.bundleIdentifier === bundleIdentifier &&
              (distributionType === undefined || config.distributionType === distributionType),
          ),
        ),
        Effect.mapError(pullFailure("list the iOS bundle configurations")),
      );

const resolveConfigured = (ctx: PullContext, config: SigningConfiguration) =>
  Effect.gen(function* () {
    const label = `${config.bundleIdentifier} (${config.distributionType})`;
    const resolved = yield* ctx.api.buildCredentials
      .resolve({
        params: { projectId: config.projectId },
        payload: {
          platform: "ios",
          bundleIdentifier: config.bundleIdentifier,
          distributionType: config.distributionType,
        },
      })
      .pipe(Effect.mapError(pullFailure(`resolve the iOS credentials configured for ${label}`)));
    if (resolved.platform !== "ios") {
      return yield* new CredentialsJsonError({
        message: `The server returned non-iOS credentials for ${label}.`,
      });
    }
    return resolved;
  });

const NO_KEY: OptionalKey = {};

/** The push and ASC keys: the configured ones, else the only ones of the certificate's team. */
const selectOptionalKeys = (
  ctx: PullContext,
  params: {
    readonly bundleIdentifier: string;
    readonly distributionType: string;
    readonly appleTeamId: string;
    readonly teams: readonly AppleTeam[];
    readonly config: IosBundleConfiguration | undefined;
  },
) =>
  Effect.gen(function* () {
    const { appleTeamId, config } = params;
    const teamsById = new Map(params.teams.map((team) => [team.id, team] as const));
    const teamLabel = makeAppleTeamLabeler(params.teams);
    const ofTeam = <Item extends { readonly appleTeamId: string | null }>(items: readonly Item[]) =>
      items.filter((item) => item.appleTeamId === appleTeamId);

    const target = `--platform ios --bundle ${params.bundleIdentifier} ${distributionFlag(params.distributionType)}`;
    // A key is bound to the app's configuration, which may not exist yet.
    const configureFirst = config === undefined ? target : undefined;

    const pushKey = toOptional(config?.applePushKeyId);
    const ascApiKey = toOptional(config?.ascApiKeyId);
    const [push, asc] = yield* Effect.all(
      [
        pushKey === undefined
          ? ctx.api.applePushKeys.list().pipe(
              Effect.map(({ items }) => {
                const usableOf = (keys: typeof items) =>
                  projectCandidates(keys, ctx.projectId, (key) => teamsById.get(key.appleTeamId));
                return pickOptionalKey({
                  what: "push key",
                  usable: usableOf(items),
                  matching: usableOf(ofTeam(items)),
                  hidden: ofTeam(items).filter((key) => !teamsById.has(key.appleTeamId)),
                  describe: (key) => pushKeyChoice(key, teamLabel(key.appleTeamId)).label,
                  bindFlag: `${target} --bind-push-key`,
                  configureFirst,
                });
              }),
            )
          : Effect.succeed({ ...NO_KEY, id: pushKey }),
        ascApiKey === undefined
          ? ctx.api.ascApiKeys.list().pipe(
              Effect.map(({ items }) => {
                const usableOf = (keys: typeof items) =>
                  projectCandidates(keys, ctx.projectId, (key) => key);
                return pickOptionalKey({
                  what: "App Store Connect API key",
                  usable: usableOf(items),
                  matching: usableOf(ofTeam(items)),
                  describe: (key) =>
                    ascApiKeyChoice(
                      key,
                      key.appleTeamId === null ? undefined : teamLabel(key.appleTeamId),
                    ).label,
                  bindFlag: `${target} --bind-asc-key`,
                  configureFirst,
                });
              }),
            )
          : Effect.succeed({ ...NO_KEY, id: ascApiKey }),
      ],
      { concurrency: "unbounded" },
    );
    return {
      pushKeyId: push.id,
      ascApiKeyId: asc.id,
      warnings: [push.warning, asc.warning].filter((warning) => warning !== undefined),
    };
  }).pipe(Effect.mapError(pullFailure("list the iOS keys")));

const listTeams = (ctx: PullContext) =>
  ctx.api.appleTeams.list().pipe(
    Effect.map(({ items }) => items),
    Effect.mapError(pullFailure("list the Apple teams")),
  );

/** The only pair this project may use, or the picked one; `undefined` when it has no credentials. */
const selectPair = (
  ctx: PullContext,
  params: {
    readonly teams: readonly AppleTeam[];
    readonly bundleIdentifier: string | undefined;
    readonly distributionType: string | undefined;
  },
) =>
  Effect.gen(function* () {
    const { bundleIdentifier, distributionType, teams } = params;
    const [certificates, profiles] = yield* Effect.all(
      [
        ctx.api.appleDistributionCertificates.list(),
        ctx.api.appleProvisioningProfiles.list({ query: compact({ bundleIdentifier }) }),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.mapError(pullFailure("list the iOS credentials")));

    const teamsById = new Map(teams.map((team) => [team.id, team] as const));
    const pairs = iosSigningPairs({
      certificates: certificates.items,
      profiles: profiles.items,
      bundleIdentifier,
      distributionType,
    });
    const candidates = projectCandidates(pairs, ctx.projectId, ({ profile }) =>
      teamsById.get(profile.appleTeamId),
    );
    const app = `${bundleIdentifier ?? "this project"}${distributionType === undefined ? "" : ` (${distributionType})`}`;
    if (candidates.length === 0) {
      const credentials = [
        ...iosCertificatesOnly(certificates.items),
        ...iosProfilesOnly(profiles.items),
      ];
      // The server lists a protected team to maintainers only, but its unprotected
      // credentials to everyone in a project it is bound to.
      if (credentials.some((item) => !teamsById.has(item.appleTeamId))) {
        return yield* unresolved("ios", {
          message: `Signing credentials that may be for ${app} belong to a protected Apple team, and this account cannot read which projects that team is bound to. They are not used until a maintainer configures them for this project.`,
          hasCredentialsJson: ctx.hasCredentialsJson,
          distributionType,
        });
      }
      const usable = projectCandidates(credentials, ctx.projectId, (item) =>
        teamsById.get(item.appleTeamId),
      );
      return usable.length === 0
        ? undefined
        : yield* unresolved("ios", {
            message: `No provisioning profile and distribution certificate that sign ${app} together are available to this project.`,
            hasCredentialsJson: ctx.hasCredentialsJson,
            distributionType,
          });
    }
    const teamLabel = makeAppleTeamLabeler(teams);
    return yield* chooseCandidate<IosSigningPair>({
      platform: "ios",
      what: `provisioning profiles for ${app}`,
      candidates,
      describe: ({ certificate, profile }) => ({
        ids: `profile ${profile.id}, certificate ${certificate.id}`,
        name: `${profile.profileName ?? profile.bundleIdentifier} (${profile.bundleIdentifier}, ${profile.distributionType}), certificate ${distributionCertChoice(certificate, teamLabel(certificate.appleTeamId)).label}`,
      }),
      hasCredentialsJson: ctx.hasCredentialsJson,
      distributionType,
    });
  });

/**
 * Which iOS credentials belong to this project: the ones its bundle configuration
 * resolves to, as in a build, else the single pair available to it.
 */
export const selectIos = (ctx: PullContext, bundleIdentifier: string | undefined) =>
  Effect.gen(function* () {
    const distributionType =
      ctx.profile?.ios === undefined
        ? undefined
        : IOS_DISTRIBUTION_TO_TYPE[ctx.profile.ios.distribution];
    const [configurations, teams] = yield* Effect.all(
      [listConfigurations(ctx, bundleIdentifier, distributionType), listTeams(ctx)],
      { concurrency: "unbounded" },
    );

    const configured = configurations.filter(isSigningConfiguration);
    if (configured.length > 0) {
      const config = yield* chooseCandidate({
        platform: "ios",
        what: `configured distribution types of ${bundleIdentifier}`,
        candidates: configured,
        describe: (item) => ({
          ids: `profile ${item.appleProvisioningProfileId}, certificate ${item.appleDistributionCertificateId}`,
          name: item.distributionType,
        }),
        hasCredentialsJson: ctx.hasCredentialsJson,
        distributionType,
      });
      const resolved = yield* resolveConfigured(ctx, config);
      const { warnings, ...keys } = yield* selectOptionalKeys(ctx, {
        bundleIdentifier: config.bundleIdentifier,
        distributionType: config.distributionType,
        appleTeamId: resolved.context.appleTeamId,
        teams,
        config,
      });
      return {
        selection: {
          bundleIdentifier: config.bundleIdentifier,
          distributionType: config.distributionType,
          certificateId: resolved.context.distributionCertificateId,
          profileId: config.appleProvisioningProfileId,
          resolved,
          ...keys,
        },
        warnings,
      } satisfies Selected<IosSelection>;
    }

    const pair = yield* selectPair(ctx, { teams, bundleIdentifier, distributionType });
    if (pair === undefined) {
      return {
        warnings: ["No iOS signing credentials are available to this project; iOS was skipped."],
      } satisfies Selected<IosSelection>;
    }
    const { certificate, profile } = pair;
    const { warnings, ...keys } = yield* selectOptionalKeys(ctx, {
      bundleIdentifier: profile.bundleIdentifier,
      distributionType: profile.distributionType,
      appleTeamId: certificate.appleTeamId,
      teams,
      config: configurations.find(
        (config) =>
          config.distributionType === profile.distributionType &&
          config.appleTeamId === certificate.appleTeamId,
      ),
    });
    return {
      selection: {
        bundleIdentifier: profile.bundleIdentifier,
        distributionType: profile.distributionType,
        certificateId: certificate.id,
        profileId: profile.id,
        ...keys,
      },
      warnings,
    } satisfies Selected<IosSelection>;
  });

const CERTIFICATE = {
  credentialType: "distribution-certificate",
  label: "distribution certificate",
  fields: ["p12Base64", "p12Password"],
} as const;

const openCertificate = (ctx: PullContext, session: VaultSession, selection: IosSelection) =>
  selection.resolved === undefined
    ? ctx.api.appleDistributionCertificates
        .download({ params: { id: selection.certificateId } })
        .pipe(
          Effect.mapError(pullFailure("download the distribution certificate")),
          Effect.flatMap((downloaded) => openSecret({ session, downloaded, ...CERTIFICATE })),
        )
    : decryptResolveSecret({
        session,
        credentialType: CERTIFICATE.credentialType,
        credentialId: selection.certificateId,
        envelope: selection.resolved.distributionCertificate,
        fields: CERTIFICATE.fields,
        hint: "Ask an org admin to check this device's vault access.",
      });

const downloadProfile = (ctx: PullContext, selection: IosSelection) =>
  selection.resolved === undefined
    ? ctx.api.appleProvisioningProfiles.download({ params: { id: selection.profileId } }).pipe(
        Effect.map((downloaded) => downloaded.profileBase64),
        Effect.mapError(pullFailure("download the provisioning profile")),
      )
    : Effect.succeed(selection.resolved.provisioningProfile.mobileprovisionBase64);

export const downloadIos = (ctx: PullContext, session: VaultSession, selection: IosSelection) =>
  Effect.gen(function* () {
    const app = {
      appId: selection.bundleIdentifier,
      distributionType: selection.distributionType,
    };
    const [certificate, profileBase64, push, asc] = yield* Effect.all(
      [
        openCertificate(ctx, session, selection),
        downloadProfile(ctx, selection),
        downloadOptionalKey(
          {
            id: selection.pushKeyId,
            what: "push key",
            download: (id) => ctx.api.applePushKeys.download({ params: { id } }),
          },
          (downloaded) =>
            openSecret({
              session,
              credentialType: "push-key",
              downloaded,
              label: "push key",
              fields: ["p8Pem"],
            }).pipe(
              Effect.map(({ p8Pem }) => ({
                file: pulledFile(
                  ctx,
                  `${downloaded.id}.p8`,
                  { type: "ios:push-key", id: downloaded.id, ...app },
                  p8Pem,
                ),
                keyId: downloaded.keyId,
                teamId: downloaded.appleTeamIdentifier,
              })),
            ),
        ),
        downloadOptionalKey(
          {
            id: selection.ascApiKeyId,
            what: "App Store Connect API key",
            download: (id) => ctx.api.ascApiKeys.getCredentials({ params: { id } }),
          },
          (key) =>
            openSecret({
              session,
              credentialType: "asc-api-key",
              // `getCredentials` keys the row id as `ascApiKeyId`; the cipher binds on `id`.
              downloaded: {
                id: key.ascApiKeyId,
                ciphertext: key.ciphertext,
                wrappedDek: key.wrappedDek,
                vaultVersion: key.vaultVersion,
                keyId: key.keyId,
                issuerId: key.issuerId,
              },
              label: "App Store Connect API key",
              fields: ["p8Pem"],
            }).pipe(
              Effect.map(({ p8Pem }) => ({
                file: pulledFile(
                  ctx,
                  `${key.ascApiKeyId}-asc.p8`,
                  { type: "ios:asc-api-key", id: key.ascApiKeyId, ...app },
                  p8Pem,
                ),
                keyId: key.keyId,
                issuerId: toOptional(key.issuerId),
              })),
            ),
        ),
      ],
      { concurrency: "unbounded" },
    );

    const certificateFile = pulledFile(
      ctx,
      `${selection.certificateId}.p12`,
      { type: "ios:distribution-certificate", id: selection.certificateId, ...app },
      fromBase64(certificate.p12Base64),
    );
    const profileFile = pulledFile(
      ctx,
      `${selection.profileId}.mobileprovision`,
      { type: "ios:provisioning-profile", id: selection.profileId, ...app },
      fromBase64(profileBase64),
    );
    const pushKey = push.value;
    const ascApiKey = asc.value;
    return {
      entry: {
        provisioningProfilePath: profileFile.row.path,
        distributionCertificate: {
          path: certificateFile.row.path,
          password: certificate.p12Password,
        },
        ...compact({
          pushKey:
            pushKey === undefined
              ? undefined
              : { path: pushKey.file.row.path, keyId: pushKey.keyId, teamId: pushKey.teamId },
          ascApiKey:
            ascApiKey === undefined
              ? undefined
              : {
                  path: ascApiKey.file.row.path,
                  keyId: ascApiKey.keyId,
                  ...compact({ issuerId: ascApiKey.issuerId }),
                },
        }),
      },
      files: [certificateFile, profileFile, pushKey?.file, ascApiKey?.file].filter(
        (file) => file !== undefined,
      ),
      warnings: [push.warning, asc.warning].filter((warning) => warning !== undefined),
    } satisfies Pulled<IosCredentialsEntry>;
  });
