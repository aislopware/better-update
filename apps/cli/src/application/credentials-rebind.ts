import { Effect } from "effect";

import { iosCertificateTypeFor } from "../lib/apple-certificate-type";
import { makeAppleTeamLabeler } from "../lib/credential-choices";
import { IOS_DISTRIBUTION_TO_TYPE } from "../lib/credentials-downloader";
import { MissingCredentialsError } from "../lib/exit-codes";
import { printHuman, printHumanKeyValue } from "../lib/output";
import { promptSelect } from "../lib/prompts";
import {
  pickIosAscKey,
  pickIosCertificate,
  resolveAndroidKeystoreId,
  resolveIosProfileId,
} from "./credentials-interactive";

import type { ApiClient } from "../services/api-client";
import type { AndroidSetupInput, IosSetupContext, IosSetupInput } from "./credentials-interactive";

// ── Android ────────────────────────────────────────────────────────

const findAndroidGroup = (api: ApiClient, input: AndroidSetupInput) =>
  Effect.gen(function* () {
    const apps = yield* api.androidApplicationIdentifiers.list({
      params: { projectId: input.projectId },
    });
    const app = apps.items.find((entry) => entry.packageName === input.applicationIdentifier);
    if (app === undefined) {
      return { app: undefined, group: undefined } as const;
    }
    const groups = yield* api.androidBuildCredentials.list({
      params: { applicationIdentifierId: app.id },
    });
    const group = groups.items.find((entry) => entry.isDefault) ?? groups.items.at(0);
    return { app, group } as const;
  });

const resolveKeystoreLabel = (api: ApiClient, keystoreId: string | null) =>
  Effect.gen(function* () {
    if (keystoreId === null) {
      return "-";
    }
    const keystores = yield* api.androidUploadKeystores.list();
    const match = keystores.items.find((entry) => entry.id === keystoreId);
    return match === undefined ? keystoreId : `${match.keyAlias} (${match.id.slice(0, 8)}…)`;
  });

export const showAndroidBinding = (api: ApiClient, input: AndroidSetupInput) =>
  Effect.gen(function* () {
    const { group } = yield* findAndroidGroup(api, input);
    if (group === undefined) {
      yield* printHuman(
        `No Android build credentials registered for ${input.applicationIdentifier}.`,
      );
      return;
    }
    const keystoreLabel = yield* resolveKeystoreLabel(api, group.androidUploadKeystoreId);
    yield* printHumanKeyValue([
      ["Application", input.applicationIdentifier],
      ["Group", group.name],
      ["Group ID", group.id],
      ["Default", group.isDefault ? "yes" : "no"],
      ["Keystore", keystoreLabel],
    ]);
  });

export const rebindAndroidKeystore = (api: ApiClient, input: AndroidSetupInput) =>
  Effect.gen(function* () {
    const { group } = yield* findAndroidGroup(api, input);
    if (group === undefined) {
      return yield* new MissingCredentialsError({
        message: `No Android build credentials group to rebind for ${input.applicationIdentifier}.`,
        hint: `Run \`better-update credentials configure --platform android --android-package ${input.applicationIdentifier}\` (without --rebind) first.`,
      });
    }

    yield* printHuman(
      `Rebinding default Android build credentials for ${input.applicationIdentifier}.`,
    );

    const choice = yield* promptSelect<"generate" | "existing">("Pick a keystore to bind:", [
      { value: "existing", label: "Pick an existing keystore" },
      { value: "generate", label: "Generate a new keystore" },
    ]);
    const keystoreId = yield* resolveAndroidKeystoreId(api, choice);

    yield* api.androidBuildCredentials.update({
      params: { id: group.id },
      payload: { androidUploadKeystoreId: keystoreId },
    });
    yield* printHuman("Default Android keystore rebind complete.");
    return undefined;
  });

// ── iOS ────────────────────────────────────────────────────────────

const fetchIosBinding = (api: ApiClient, input: IosSetupInput) =>
  Effect.gen(function* () {
    const distributionType = IOS_DISTRIBUTION_TO_TYPE[input.distribution];
    const configs = yield* api.iosBundleConfigurations.list({
      params: { projectId: input.projectId },
    });
    return configs.items.find(
      (entry) =>
        entry.bundleIdentifier === input.bundleIdentifier &&
        entry.distributionType === distributionType,
    );
  });

const labelDistributionCertificate = (
  api: ApiClient,
  id: string | null,
  teamLabel: (teamRowId: string) => string,
) =>
  Effect.gen(function* () {
    if (id === null) {
      return "-";
    }
    const certs = yield* api.appleDistributionCertificates.list();
    const match = certs.items.find((entry) => entry.id === id);
    return match === undefined
      ? id
      : `${match.serialNumber.slice(0, 12)}… (team ${teamLabel(match.appleTeamId)})`;
  });

const labelProvisioningProfile = (api: ApiClient, id: string | null) =>
  Effect.gen(function* () {
    if (id === null) {
      return "-";
    }
    const profiles = yield* api.appleProvisioningProfiles.list({ query: {} });
    const match = profiles.items.find((entry) => entry.id === id);
    if (match === undefined) {
      return id;
    }
    return match.profileName ?? match.developerPortalIdentifier ?? id;
  });

const labelAscApiKey = (api: ApiClient, id: string | null) =>
  Effect.gen(function* () {
    if (id === null) {
      return "-";
    }
    const keys = yield* api.ascApiKeys.list();
    const match = keys.items.find((entry) => entry.id === id);
    return match === undefined ? id : `${match.name} (${match.keyId})`;
  });

const labelPushKey = (api: ApiClient, id: string | null) =>
  Effect.gen(function* () {
    if (id === null) {
      return "-";
    }
    const keys = yield* api.applePushKeys.list();
    const match = keys.items.find((entry) => entry.id === id);
    return match === undefined ? id : match.keyId;
  });

export const showIosBinding = (api: ApiClient, input: IosSetupInput) =>
  Effect.gen(function* () {
    const config = yield* fetchIosBinding(api, input);
    if (config === undefined) {
      yield* printHuman(
        `No iOS bundle configuration for ${input.bundleIdentifier} (${input.distribution}).`,
      );
      return;
    }
    const teamLabel = makeAppleTeamLabeler((yield* api.appleTeams.list()).items);
    const [certLabel, profileLabel, ascLabel, pushLabel] = yield* Effect.all(
      [
        labelDistributionCertificate(api, config.appleDistributionCertificateId, teamLabel),
        labelProvisioningProfile(api, config.appleProvisioningProfileId),
        labelAscApiKey(api, config.ascApiKeyId),
        labelPushKey(api, config.applePushKeyId),
      ],
      { concurrency: "unbounded" },
    );
    yield* printHumanKeyValue([
      ["Bundle", config.bundleIdentifier],
      ["Distribution", config.distributionType],
      ["Apple team", teamLabel(config.appleTeamId)],
      ["Bundle config ID", config.id],
      ["Distribution cert", certLabel],
      ["Provisioning profile", profileLabel],
      ["ASC API key", ascLabel],
      ["APNs push key", pushLabel],
    ]);
  });

export const rebindIosBundle = (api: ApiClient, input: IosSetupInput) =>
  Effect.gen(function* () {
    const config = yield* fetchIosBinding(api, input);
    if (config === undefined) {
      return yield* new MissingCredentialsError({
        message: `No iOS bundle configuration to rebind for ${input.bundleIdentifier} (${input.distribution}).`,
        hint: `Run \`better-update credentials configure --platform ios --bundle ${input.bundleIdentifier} --distribution ${input.distribution}\` (without --rebind) first.`,
      });
    }

    yield* printHuman(`Rebinding iOS bundle ${input.bundleIdentifier} (${input.distribution}).`);

    const distributionType = IOS_DISTRIBUTION_TO_TYPE[input.distribution];
    const { certId, cert } = yield* pickIosCertificate(api, {
      certificateType: iosCertificateTypeFor(distributionType),
      appleTeamId: config.appleTeamId,
    });
    const ascKeyId = yield* pickIosAscKey(api, cert.appleTeamId);
    const ctx: IosSetupContext = { certId, cert, ascKeyId, distributionType };
    const profileId = yield* resolveIosProfileId(api, input, ctx);

    yield* api.iosBundleConfigurations.update({
      params: { id: config.id },
      payload: {
        appleDistributionCertificateId: certId,
        appleProvisioningProfileId: profileId,
        ascApiKeyId: ascKeyId,
      },
    });
    yield* printHuman("iOS bundle configuration rebind complete.");
    return undefined;
  });
