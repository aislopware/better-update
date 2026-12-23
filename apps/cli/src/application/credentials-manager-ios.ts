import { Console, Effect } from "effect";

import { iosCertificateTypeFor } from "../lib/apple-certificate-type";
import { applePortalTeamId, promptAppleTeamId } from "../lib/apple-team-identifier";
import { makeAppleTeamLabeler, pushKeyChoice } from "../lib/credential-choices";
import { ascKeyRequestContext } from "../lib/credentials-generator-apple";
import { uploadCredential } from "../lib/credentials-manager";
import { CredentialValidationError, MissingCredentialsError } from "../lib/exit-codes";
import { printHuman, printKeyValue } from "../lib/output";
import { promptSelect, promptText } from "../lib/prompts";
import { issueCertificate } from "./certificate-issue";
import {
  ensureIosCredentials,
  pickIosAscKey,
  pickIosCertificate,
  resolveIosProfileId,
} from "./credentials-interactive";
import { createApnsKeyViaAppleId, defaultApnsKeyName } from "./credentials-interactive-apple-id";
import { regenerateProvisioningProfile } from "./credentials-interactive-profile";
import { iosAscKeysMenu } from "./credentials-manager-ios-asc";
import { revokeIosDistributionCert, revokeIosPushKey } from "./credentials-manager-ios-revoke";
import {
  announce,
  APPLE_PUSH_KEY_PORTAL_URL,
  BACK,
  DISTRIBUTION_OPTIONS,
  matchDistribution,
  pickAndDelete,
  promptForBundleConfig,
  safely,
  safePrompt,
} from "./credentials-manager-shared";
import { showIosBinding } from "./credentials-rebind";

import type { IosDistribution } from "../lib/build-profile";
import type { IosSetupContext } from "./credentials-interactive";
import type { MenuEffect, WizardContext } from "./credentials-manager-shared";

const APPLE_TEN_CHARS = /^[A-Z0-9]{10}$/u;

// ── Actions ──────────────────────────────────────────────────────

const setupIosProjectCredentials = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const bundleIdentifier = ctx.iosBundleId ?? (yield* promptText("iOS bundle identifier"));
    const distribution = yield* promptSelect<IosDistribution>(
      "Distribution type",
      DISTRIBUTION_OPTIONS,
    );
    yield* ensureIosCredentials(
      ctx.api,
      { projectId: ctx.projectId, bundleIdentifier, distribution },
      { freezeCredentials: false },
    );
    yield* Console.log("");
    yield* showIosBinding(ctx.api, {
      projectId: ctx.projectId,
      bundleIdentifier,
      distribution,
    });
  });

const useExistingIosDistributionCert = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const config = yield* promptForBundleConfig(ctx);
    yield* Console.log(
      `Re-binding certificate + provisioning profile for ${config.bundleIdentifier} (${config.distributionType}).`,
    );
    const { certId, cert } = yield* pickIosCertificate(ctx.api, {
      certificateType: iosCertificateTypeFor(config.distributionType),
      appleTeamId: config.appleTeamId,
    });
    const ascKeyId = yield* pickIosAscKey(ctx.api, cert.appleTeamId);
    const setupCtx: IosSetupContext = {
      certId,
      cert,
      ascKeyId,
      distributionType: config.distributionType,
    };
    const profileId = yield* resolveIosProfileId(
      ctx.api,
      {
        projectId: ctx.projectId,
        bundleIdentifier: config.bundleIdentifier,
        distribution: matchDistribution(config.distributionType),
      },
      setupCtx,
    );
    yield* ctx.api.iosBundleConfigurations.update({
      params: { id: config.id },
      payload: {
        appleDistributionCertificateId: certId,
        appleProvisioningProfileId: profileId,
        ascApiKeyId: ascKeyId,
      },
    });
    yield* Console.log("Bundle configuration updated.");
  });

const generateNewIosDistributionCert = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const ascKeys = yield* ctx.api.ascApiKeys.list();
    const teamKeys = ascKeys.items.filter((entry) => entry.appleTeamId !== null);
    if (teamKeys.length === 0) {
      return yield* new MissingCredentialsError({
        message: "No ASC API key linked to an Apple team.",
        hint: "Add one under App Store Connect API Key first. An uploaded key must be given its Apple Team ID.",
      });
    }
    const ascKeyId = yield* promptSelect<string>(
      "ASC API key to issue against",
      teamKeys.map((key) => ({ value: key.id, label: `${key.name} (${key.keyId})` })),
    );
    yield* Console.log("Requesting a distribution certificate from Apple...");
    const context = yield* ascKeyRequestContext(ctx.api, ascKeyId);
    const created = yield* issueCertificate(ctx.api, context, "IOS_DISTRIBUTION");
    yield* Console.log("Distribution certificate generated.");
    yield* printKeyValue([
      ["ID", created.id],
      ["Serial", created.serialNumber],
      ["Apple team", created.appleTeamIdentifier],
    ]);
    return undefined;
  });

const promptPushKeyMethod = () =>
  promptSelect<"apple-id" | "upload">("How do you want to provide the APNs auth key?", [
    {
      value: "apple-id",
      label: "Create a new key by logging in with your Apple ID (recommended)",
    },
    { value: "upload", label: "Upload a .p8 you already downloaded from the Apple portal" },
  ]);

/** Create a push key through the Apple ID, or store a `.p8` downloaded from the portal. */
const addPushKey = (ctx: WizardContext, defaultTeamRowId: string | null) =>
  Effect.gen(function* () {
    if ((yield* promptPushKeyMethod()) === "apple-id") {
      const created = yield* createApnsKeyViaAppleId(ctx.api, defaultApnsKeyName());
      yield* Console.log("APNs push key created and registered.");
      return created;
    }
    yield* printHuman("Apple does not expose APNs key creation via the public ASC API.");
    yield* printHuman(`Create one here, download .p8, then return: ${APPLE_PUSH_KEY_PORTAL_URL}`);
    const keyId = (yield* promptText("APNs key ID (10 uppercase alphanumeric)"))
      .trim()
      .toUpperCase();
    if (!APPLE_TEN_CHARS.test(keyId)) {
      return yield* new CredentialValidationError({
        message: `Push key ID "${keyId}" must be 10 uppercase alphanumeric characters.`,
      });
    }
    const appleTeamIdentifier = yield* promptAppleTeamId(
      yield* applePortalTeamId(ctx.api, defaultTeamRowId),
    );
    const p8Path = yield* promptText("Path to the AuthKey_XXXXXXXXXX.p8 file");
    const created = yield* uploadCredential(ctx.api, {
      platform: "ios",
      type: "push-key",
      name: keyId,
      filePath: p8Path,
      keyId,
      appleTeamIdentifier,
    });
    yield* Console.log("APNs push key registered.");
    return { id: created.id, keyId, appleTeamIdentifier, name: created.name };
  });

const addIosPushKey = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const { items } = yield* ctx.api.ascApiKeys.list();
    // One team in use: a likely answer, but still the user's to confirm.
    const teams = new Set(items.flatMap((key) => key.appleTeamId ?? []));
    const [onlyTeam = null] = teams;
    const created = yield* addPushKey(ctx, teams.size === 1 ? onlyTeam : null);
    yield* printKeyValue([
      ["ID", created.id],
      ["Key ID", created.keyId],
      ["Apple team", created.appleTeamIdentifier],
      ["Name", created.name],
    ]);
  });

const bindIosPushKey = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const keys = yield* ctx.api.applePushKeys.list();
    if (keys.items.length === 0) {
      return yield* new MissingCredentialsError({
        message: "No APNs auth keys uploaded yet.",
        hint: "Run 'Add a new push key' first.",
      });
    }
    const config = yield* promptForBundleConfig(ctx);
    const teamLabel = makeAppleTeamLabeler((yield* ctx.api.appleTeams.list()).items);
    const pushKeyId = yield* promptSelect<string>(
      "Select a push key to bind",
      keys.items.map((key) => pushKeyChoice(key, teamLabel(key.appleTeamId))),
    );
    yield* ctx.api.iosBundleConfigurations.update({
      params: { id: config.id },
      payload: { applePushKeyId: pushKeyId },
    });
    yield* Console.log(
      `Bound push key ${pushKeyId} to ${config.bundleIdentifier} (${config.distributionType}).`,
    );
    return undefined;
  });

const setupProjectPushNotifications = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const keys = yield* ctx.api.applePushKeys.list();
    const choice =
      keys.items.length === 0
        ? "add"
        : yield* promptSelect<"add" | "existing">("How would you like to set up the push key?", [
            { value: "existing", label: `Use an existing push key (${String(keys.items.length)})` },
            { value: "add", label: "Add a new push key" },
          ]);
    const config = yield* promptForBundleConfig(ctx);
    const teams = keys.items.length === 0 ? [] : (yield* ctx.api.appleTeams.list()).items;
    const teamLabel = makeAppleTeamLabeler(teams);
    const pushKeyId =
      choice === "add"
        ? (yield* addPushKey(ctx, config.appleTeamId)).id
        : yield* promptSelect<string>(
            "Select a push key to bind",
            keys.items.map((key) => pushKeyChoice(key, teamLabel(key.appleTeamId))),
          );
    yield* ctx.api.iosBundleConfigurations.update({
      params: { id: config.id },
      payload: { applePushKeyId: pushKeyId },
    });
    yield* Console.log(
      `Push notifications set up: key ${pushKeyId} bound to ${config.bundleIdentifier} (${config.distributionType}).`,
    );
    return undefined;
  });

// ── Menus ────────────────────────────────────────────────────────

const refreshIosProvisioningProfile = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const config = yield* promptForBundleConfig(ctx);
    yield* regenerateProvisioningProfile(ctx.api, {
      projectId: ctx.projectId,
      bundleIdentifier: config.bundleIdentifier,
      distribution: matchDistribution(config.distributionType),
    });
  });

const iosBuildCredentialsMenu = (ctx: WizardContext): MenuEffect =>
  Effect.gen(function* () {
    yield* announce("iOS > Build Credentials");
    const choice = yield* safePrompt(
      promptSelect<string>("What do you want to do?", [
        { value: "setup", label: "Set up project credentials (cert + profile + bind)" },
        { value: "use-existing-cert", label: "Use an existing distribution certificate" },
        { value: "generate-cert", label: "Add a new distribution certificate" },
        { value: "refresh-profile", label: "Refresh provisioning profile (re-issue from Apple)" },
        {
          value: "revoke-cert",
          label: "Revoke a distribution certificate (Apple Developer Portal)",
        },
        { value: "delete-cert", label: "Delete a distribution certificate (local only)" },
        { value: "delete-profile", label: "Delete a provisioning profile" },
        { value: BACK, label: "Go back" },
      ]),
    );
    if (choice === BACK) {
      return;
    }
    if (choice === "setup") {
      yield* safely("setup", setupIosProjectCredentials(ctx));
    } else if (choice === "use-existing-cert") {
      yield* safely("use existing cert", useExistingIosDistributionCert(ctx));
    } else if (choice === "generate-cert") {
      yield* safely("generate cert", generateNewIosDistributionCert(ctx));
    } else if (choice === "refresh-profile") {
      yield* safely("refresh provisioning profile", refreshIosProvisioningProfile(ctx));
    } else if (choice === "revoke-cert") {
      yield* safely("revoke cert", revokeIosDistributionCert(ctx));
    } else if (choice === "delete-cert") {
      yield* safely(
        "delete cert",
        pickAndDelete(ctx, "distribution-certificate", "iOS distribution certificate"),
      );
    } else if (choice === "delete-profile") {
      yield* safely(
        "delete profile",
        pickAndDelete(ctx, "provisioning-profile", "iOS provisioning profile"),
      );
    }
    yield* iosBuildCredentialsMenu(ctx);
  });

const iosPushKeysMenu = (ctx: WizardContext): MenuEffect =>
  Effect.gen(function* () {
    yield* announce("iOS > Push Notifications");
    const choice = yield* safePrompt(
      promptSelect<string>("What do you want to do?", [
        { value: "setup", label: "Set up your project to use Push Notifications" },
        { value: "add", label: "Add a new push key" },
        { value: "bind", label: "Use an existing push key" },
        { value: "revoke", label: "Revoke a push key (Apple Developer Portal)" },
        { value: "remove", label: "Remove a push key (local only)" },
        { value: BACK, label: "Go back" },
      ]),
    );
    if (choice === BACK) {
      return;
    }
    if (choice === "setup") {
      yield* safely("set up push notifications", setupProjectPushNotifications(ctx));
    } else if (choice === "add") {
      yield* safely("add push key", addIosPushKey(ctx));
    } else if (choice === "bind") {
      yield* safely("bind push key", bindIosPushKey(ctx));
    } else if (choice === "revoke") {
      yield* safely("revoke push key", revokeIosPushKey(ctx));
    } else if (choice === "remove") {
      yield* safely("remove push key", pickAndDelete(ctx, "push-key", "APNs push key"));
    }
    yield* iosPushKeysMenu(ctx);
  });

const credentialsJsonMenuIos = (): MenuEffect =>
  Effect.gen(function* () {
    yield* announce("iOS > credentials.json");
    const choice = yield* safePrompt(
      promptSelect<string>("What do you want to do?", [
        { value: "pull", label: "Download credentials to local credentials.json" },
        { value: "push", label: "Upload credentials.json to the server" },
        { value: BACK, label: "Go back" },
      ]),
    );
    if (choice === BACK) {
      return;
    }
    const cmd = choice === "pull" ? "credentials sync pull" : "credentials sync push";
    yield* printHuman(
      `Run: \`better-update ${cmd}\` from your project root for the full file-aware flow.`,
    );
    yield* credentialsJsonMenuIos();
  });

export const iosMenu = (ctx: WizardContext): MenuEffect =>
  Effect.gen(function* () {
    yield* announce("iOS");
    const choice = yield* safePrompt(
      promptSelect<string>("What do you want to manage?", [
        { value: "build", label: "Build Credentials (cert + provisioning profile)" },
        { value: "push", label: "Push Notifications (APNs auth key)" },
        { value: "asc", label: "App Store Connect API Key" },
        { value: "json", label: "credentials.json (sync push/pull)" },
        { value: BACK, label: "Go back" },
      ]),
    );
    if (choice === BACK) {
      return;
    }
    if (choice === "build") {
      yield* iosBuildCredentialsMenu(ctx);
    } else if (choice === "push") {
      yield* iosPushKeysMenu(ctx);
    } else if (choice === "asc") {
      yield* iosAscKeysMenu(ctx);
    } else if (choice === "json") {
      yield* credentialsJsonMenuIos();
    }
    yield* iosMenu(ctx);
  });
