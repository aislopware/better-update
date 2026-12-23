import { compact, toOptional } from "@better-update/type-guards";
import { Effect, Ref } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { messageOf } from "../lib/apple-asc-connect";
import { iosCertificateNoun, iosCertificateTypeFor } from "../lib/apple-certificate-type";
import { distributionCertChoice } from "../lib/credential-choices";
import { IOS_DISTRIBUTION_TO_TYPE } from "../lib/credentials-downloader";
import {
  generateAndUploadApnsKeyViaAppleId,
  listApnsKeysViaAppleId,
  revokeApnsKeyViaAppleId,
} from "../lib/credentials-generator-apns";
import {
  AppleIdGenerateFailedError,
  generateAndUploadProvisioningProfile,
} from "../lib/credentials-generator-apple";
import { CredentialValidationError, MissingCredentialsError } from "../lib/exit-codes";
import { upsertIosBundleConfiguration } from "../lib/ios-bundle-config-upsert";
import {
  iosCertificatesOfKind,
  printHiddenDevelopmentCertificateHint,
} from "../lib/ios-certificates-of-kind";
import { printHuman } from "../lib/output";
import { promptConfirm, promptMultiSelect, promptSelect } from "../lib/prompts";
import { printWarn } from "../lib/warning-style";
import { AppleAuth } from "../services/apple-auth";
import { createAscKeyFromSession } from "./asc-key-resolve";
import { issueCertificate } from "./certificate-issue";

import type { IosCertificateType } from "../lib/apple-certificate-type";
import type { IosDistribution } from "../lib/build-profile";
import type { ApiClient } from "../services/api-client";
import type { AppleAuthSession } from "../services/apple-auth";

export interface AppleIdIosSetupInput {
  readonly projectId: string;
  readonly bundleIdentifier: string;
  readonly distribution: IosDistribution;
  /** The bundle is an App Clip, whose App ID has to exist already. */
  readonly appClip?: boolean | undefined;
}

export type IosSetupPath = "apple-id" | "asc-key";

export const chooseIosSetupPath = (api: ApiClient) =>
  Effect.gen(function* () {
    const ascKeys = yield* api.ascApiKeys.list();
    const hasAscKeys = ascKeys.items.some((key) => key.appleTeamId !== null);
    if (!hasAscKeys) {
      // No ASC keys configured — Apple ID is the only option. Skip the prompt.
      return "apple-id";
    }
    return yield* promptSelect<IosSetupPath>(
      "How would you like to provide your iOS credentials?",
      [
        { value: "apple-id", label: "Login with Apple ID (recommended for interactive use)" },
        { value: "asc-key", label: "Use an App Store Connect API key" },
      ],
    );
  });

// ── APNs push keys via Apple ID ──────────────────────────────────

export const defaultApnsKeyName = () =>
  `better-update APNs (${new Date().toISOString().slice(0, 10)})`;

// Apple caps a team at two APNs keys. On a create-limit hit, let the user revoke
// existing keys and retry (mirrors issueCertificate).
const apnsKeyLimitRecover = (ctx: RequestContext) =>
  Effect.gen(function* () {
    yield* printHuman("");
    yield* printHuman("Apple reports the APNs key limit was hit (max 2 keys per team).");
    const keys = yield* listApnsKeysViaAppleId(ctx);
    const revocable = keys.filter((entry) => entry.canRevoke);
    if (revocable.length === 0) {
      return yield* new CredentialValidationError({
        message: "Apple says the APNs key limit is hit but no revocable keys were returned.",
      });
    }
    const toRevoke = yield* promptMultiSelect<string>(
      "Select one or more APNs keys to revoke before retrying",
      revocable.map((entry) => ({
        value: entry.developerPortalKeyId,
        label: `${entry.name} (${entry.developerPortalKeyId})`,
      })),
      { required: true },
    );
    yield* Effect.forEach(toRevoke, (id) => revokeApnsKeyViaAppleId(ctx, id), {
      concurrency: "unbounded",
    });
    yield* printHuman(`Revoked ${toRevoke.length} key(s); retrying creation...`);
    return undefined;
  });

/**
 * Log in with Apple ID, create a fresh APNs `.p8` on the portal, download it, and
 * upload it end-to-end encrypted — recovering interactively from the key limit.
 * Returns the stored credential; callers render their own success output. Shared
 * by the `generate push-key` command and the interactive wizard.
 */
export const createApnsKeyViaAppleId = (api: ApiClient, name: string) =>
  Effect.gen(function* () {
    const auth = yield* AppleAuth;
    const session = yield* auth.ensureLoggedIn();
    const ctx = auth.buildRequestContext(session);
    const generate = generateAndUploadApnsKeyViaAppleId(api, {
      context: ctx,
      appleTeamIdentifier: session.teamId,
      appleTeamName: session.teamName,
      name,
    });
    return yield* generate.pipe(
      Effect.catchTag("ApnsKeyLimitError", () =>
        apnsKeyLimitRecover(ctx).pipe(Effect.flatMap(() => generate)),
      ),
    );
  });

const GENERATE_NEW = "__generate__";

const chooseDistributionCertViaAppleId = (
  api: ApiClient,
  session: { readonly ctx: RequestContext; readonly teamId: string },
  certificateType: IosCertificateType,
) =>
  Effect.gen(function* () {
    const noun = iosCertificateNoun(certificateType);
    const generate = Effect.gen(function* () {
      yield* printHuman(`Generating a ${noun} via Apple ID...`);
      const created = yield* issueCertificate(api, session.ctx, certificateType);
      return { id: created.id, appleTeamId: created.appleTeamId };
    });
    const [teams, all] = yield* Effect.all(
      [api.appleTeams.list(), api.appleDistributionCertificates.list()],
      { concurrency: 2 },
    );
    const team = teams.items.find((entry) => entry.appleTeamId === session.teamId);
    const { matching: items, mayHideDevelopment } = yield* iosCertificatesOfKind(
      api,
      team === undefined ? [] : all.items.filter((cert) => cert.appleTeamId === team.id),
      certificateType,
    );
    if (items.length === 0) {
      if (mayHideDevelopment) {
        yield* printHuman(`No ${noun} found in this organization for this Apple team.`);
        yield* printHiddenDevelopmentCertificateHint;
        // Apple allows a team only a few, so a stored one must not cost a slot.
        const issueNew = yield* promptConfirm(`Generate a new ${noun}?`, { initialValue: true });
        if (!issueNew) {
          return yield* new MissingCredentialsError({
            message: `Aborted — no ${noun} available.`,
            hint: "Remove the stored certificate, upload its .p12 again, then retry.",
          });
        }
      }
      return yield* generate;
    }
    const choice = yield* promptSelect<string>(`Select a ${noun} (or 'generate' for a fresh one)`, [
      { value: GENERATE_NEW, label: `Generate a new ${noun}` },
      ...items.map((cert) => distributionCertChoice(cert, team?.name ?? session.teamId)),
    ]);
    if (choice === GENERATE_NEW) {
      return yield* generate;
    }
    const cert = items.find((entry) => entry.id === choice);
    if (cert === undefined) {
      return yield* new AppleIdGenerateFailedError({
        step: "pick-certificate",
        message: `Selected certificate ${choice} not found after listing`,
      });
    }
    return { id: cert.id, appleTeamId: cert.appleTeamId };
  });

/**
 * After a successful cookie-session setup/regeneration, offer to mint an ASC API
 * key from the SAME session — the 2FA login the user just performed becomes the
 * last one, since a bound key drives every future regeneration headless over
 * the ASC API. Declines and failures return null (best-effort: the cookie path
 * already delivered the credential).
 */
const offerAscKeyFromSession = (api: ApiClient, ctx: RequestContext, appleTeamIdentifier: string) =>
  createAscKeyFromSession(api, {
    ctx,
    appleTeamIdentifier,
    confirmMessage:
      "Create an App Store Connect API key from this session and bind it, so future regenerations skip the Apple ID login?",
  }).pipe(
    Effect.map((created) => (created === null ? null : created.id)),
    Effect.catch((error) =>
      printWarn(
        `could not create an ASC API key (${messageOf(error)}). Continuing with Apple ID login for future regenerations.`,
      ).pipe(Effect.as(null)),
    ),
  );

/** An Apple ID login that worked for a bundle, and that bundle's Apple team (internal id). */
export interface AppleLogin {
  readonly appleTeamId: string;
  readonly session: AppleAuthSession;
}

/** What the Apple ID path asks once per run instead of once per bundle. */
export interface AppleIdRunMemo {
  /** The mint-an-ASC-key-from-this-session offer was already answered this run. */
  readonly ascKeyOfferSettled: Ref.Ref<boolean>;
  /**
   * The last login that worked. A login asks a member of several teams to pick
   * one, and it switches the cookies of the whole process, so only the latest
   * is kept.
   */
  readonly appleLogin: Ref.Ref<AppleLogin | null>;
}

/**
 * The certificate of a previous target, reused across a multi-target Apple ID
 * setup loop: it is a team-wide decision, so only the per-bundle profile
 * generation repeats.
 */
export interface AppleIdSetupReuse {
  readonly certId: string;
  readonly certAppleTeamId: string;
  readonly ascApiKeyId: string | null;
}

export interface AppleIdSetupMemo extends AppleIdRunMemo {
  readonly appleId: Ref.Ref<AppleIdSetupReuse | null>;
}

/**
 * Log in for a bundle of `appleTeamId`, reusing this run's login for the same
 * team. Omit the team when no certificate has decided it yet.
 */
const loginForTeam = (appleTeamId: string | undefined, memo: AppleIdRunMemo | undefined) =>
  Effect.gen(function* () {
    const auth = yield* AppleAuth;
    const remembered = memo === undefined ? null : yield* Ref.get(memo.appleLogin);
    if (remembered !== null && remembered.appleTeamId === appleTeamId) {
      return { session: remembered.session, ctx: auth.buildRequestContext(remembered.session) };
    }
    const session = yield* auth.ensureLoggedIn();
    yield* printHuman(
      `Logged in as ${session.username}. Team: ${session.teamName ?? session.teamId} (${session.teamId}).`,
    );
    return { session, ctx: auth.buildRequestContext(session) };
  });

/** Call this only after Apple accepted the login for the team: a wrong pick must be asked again. */
const rememberLogin = (login: AppleLogin, memo: AppleIdRunMemo | undefined) =>
  memo === undefined ? Effect.void : Ref.set(memo.appleLogin, login);

const offerAscKeyOnce = (
  api: ApiClient,
  ctx: RequestContext,
  appleTeamIdentifier: string,
  memo: AppleIdRunMemo | undefined,
) =>
  Effect.gen(function* () {
    const settled = memo !== undefined && (yield* Ref.getAndSet(memo.ascKeyOfferSettled, true));
    return settled ? null : yield* offerAscKeyFromSession(api, ctx, appleTeamIdentifier);
  });

export const setupIosViaAppleId = (
  api: ApiClient,
  input: AppleIdIosSetupInput,
  memo?: AppleIdSetupMemo,
) =>
  Effect.gen(function* () {
    const cached = memo === undefined ? null : yield* Ref.get(memo.appleId);
    const { session, ctx } = yield* loginForTeam(cached?.certAppleTeamId, memo);
    if (cached !== null) {
      yield* printHuman("Reusing the certificate picked for the previous target.");
    }
    const distributionType = IOS_DISTRIBUTION_TO_TYPE[input.distribution];
    const cert =
      cached === null
        ? yield* chooseDistributionCertViaAppleId(
            api,
            { ctx, teamId: session.teamId },
            iosCertificateTypeFor(distributionType),
          )
        : { id: cached.certId, appleTeamId: cached.certAppleTeamId };
    yield* printHuman("Generating provisioning profile via Apple ID...");
    const profile = yield* generateAndUploadProvisioningProfile(api, {
      context: ctx,
      distributionCertificateId: cert.id,
      bundleIdentifier: input.bundleIdentifier,
      distributionType,
      appClip: input.appClip,
    });
    yield* rememberLogin({ appleTeamId: cert.appleTeamId, session }, memo);
    const ascApiKeyId =
      cached?.ascApiKeyId ?? (yield* offerAscKeyOnce(api, ctx, session.teamId, memo));
    if (memo !== undefined) {
      yield* Ref.set(memo.appleId, {
        certId: cert.id,
        certAppleTeamId: cert.appleTeamId,
        ascApiKeyId,
      });
    }
    // A declined offer leaves ascApiKeyId unset; existing bindings (if any) are
    // preserved by the upsert.
    yield* upsertIosBundleConfiguration(api, {
      projectId: input.projectId,
      bundleIdentifier: input.bundleIdentifier,
      distributionType,
      appleTeamId: cert.appleTeamId,
      appleDistributionCertificateId: cert.id,
      appleProvisioningProfileId: profile.id,
      ...compact({ ascApiKeyId: toOptional(ascApiKeyId) }),
    });
    return undefined;
  });

export interface AppleIdRegenerateInput {
  readonly bundleIdentifier: string;
  readonly distributionCertificateId: string;
  readonly distributionType: "APP_STORE" | "AD_HOC" | "DEVELOPMENT" | "ENTERPRISE";
  readonly bundleConfigurationId: string;
  /** Internal id of the bundle configuration's Apple team. */
  readonly appleTeamId: string;
}

export const regenerateProvisioningProfileViaAppleId = (
  api: ApiClient,
  input: AppleIdRegenerateInput,
  memo?: AppleIdRunMemo,
) =>
  Effect.gen(function* () {
    const { session, ctx } = yield* loginForTeam(input.appleTeamId, memo);
    yield* printHuman("Regenerating provisioning profile via Apple ID...");
    const created = yield* generateAndUploadProvisioningProfile(api, {
      context: ctx,
      distributionCertificateId: input.distributionCertificateId,
      bundleIdentifier: input.bundleIdentifier,
      distributionType: input.distributionType,
    });
    yield* rememberLogin({ appleTeamId: input.appleTeamId, session }, memo);
    // Reaching this path means the bundle has no bound ASC key AND the org holds
    // none for the team (the caller already offered existing keys) — minting one
    // from the session we just opened is the only way out of the login loop.
    const ascApiKeyId = yield* offerAscKeyOnce(api, ctx, session.teamId, memo);
    yield* api.iosBundleConfigurations.update({
      params: { id: input.bundleConfigurationId },
      payload: {
        appleProvisioningProfileId: created.id,
        ...compact({ ascApiKeyId: toOptional(ascApiKeyId) }),
      },
    });
    if (ascApiKeyId !== null) {
      yield* printHuman("ASC API key bound — future regenerations skip Apple ID login.");
    }
    return created;
  });
