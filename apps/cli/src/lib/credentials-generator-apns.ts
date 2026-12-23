import { compact, toOptional } from "@better-update/type-guards";
// @expo/apple-utils is ncc-bundled CJS; `import * as` only surfaces `default`/`module.exports`
// via Node ESM's cjs-module-lexer, so the entity managers + enums (Keys, ...) are read off
// the default import.
import AppleUtils from "@expo/apple-utils";
import { Data, Effect } from "effect";

import {
  openVaultSessionInteractive,
  sealForUpload,
  toUploadEnvelope,
} from "../application/credential-cipher";
import { rescueUnstoredKey } from "./credential-rescue";
import { AppleIdGenerateFailedError, messageOf, wrap } from "./credentials-generator-apple";
import {
  requireDeletableStoredCopy,
  requireSessionOnTeam,
} from "./credentials-generator-apple-revoke";
import { autoBindProjectId } from "./project-link";

import type { ApiClient } from "../services/api-client";

// ── APNs push keys (.p8) via Apple ID ─────────────────────────────
// Apple does not expose APNs key creation on the public ASC REST API — only the
// Developer Portal session (the same Apple ID cookie session used for
// certs/profiles in credentials-generator-apple-id). apple-utils' `Keys`
// manager wraps those portal endpoints.

// Apple Push Notification service config id (Keys.AppStoreKeyServiceConfigID.APNS).
// Hardcoded so the APNs filter does not depend on the enum surviving the CJS bundle.
const APNS_SERVICE_ID = "U27F4V844T";

// At the per-team cap, Apple's portal returns a plain server error ("…maximum
// allowed number of team scoped Keys…") — apple-utils does NOT wrap it as a typed
// MaxKeysCreatedError in this path (verified live), so match the wording too,
// mirroring CERT_LIMIT_PATTERN. Without this the revoke-and-retry never triggers.
const APNS_KEY_LIMIT_PATTERN = /maximum allowed number of .*keys/iu;

// Apple caps a team at two APNs auth keys. apple-utils throws MaxKeysCreatedError
// when the create would exceed that; we surface it as a dedicated tag so the
// command layer can offer an interactive revoke-and-retry (mirrors CertificateLimitError).
export class ApnsKeyLimitError extends Data.TaggedError("ApnsKeyLimitError")<{
  readonly message: string;
}> {}

const wrapKeyCreate = <T>(run: () => Promise<T>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => {
      const message = messageOf(cause);
      return cause instanceof AppleUtils.Keys.MaxKeysCreatedError ||
        APNS_KEY_LIMIT_PATTERN.test(message)
        ? new ApnsKeyLimitError({ message })
        : new AppleIdGenerateFailedError({ step: "apple-create-key", message });
    },
  });

export interface GenerateApnsKeyViaAppleIdInput {
  readonly context: AppleUtils.RequestContext;
  readonly appleTeamIdentifier: string;
  readonly appleTeamName: string | null;
  readonly name: string;
}

export const generateAndUploadApnsKeyViaAppleId = (
  api: ApiClient,
  input: GenerateApnsKeyViaAppleIdInput,
) =>
  Effect.gen(function* () {
    const ctx = input.context;
    // Before the key exists, so a wrong passphrase costs nothing on Apple's side.
    const session = yield* openVaultSessionInteractive(api);

    const key = yield* wrapKeyCreate(async () =>
      AppleUtils.Keys.createKeyAsync(ctx, { name: input.name, isApns: true }),
    );

    // Download immediately — Apple burns `canDownload` after the first fetch.
    const p8Pem = yield* wrap("apple-download-key", async () =>
      AppleUtils.Keys.downloadKeyAsync(ctx, { id: key.id }),
    );

    const metadata = { keyId: key.id, appleTeamIdentifier: input.appleTeamIdentifier };

    const store = Effect.gen(function* () {
      const envelope = yield* sealForUpload({
        session,
        credentialType: "push-key",
        metadata,
        secret: { p8Pem },
      });
      return yield* api.applePushKeys.upload({
        payload: {
          ...toUploadEnvelope(envelope),
          ...metadata,
          ...compact({ appleTeamName: toOptional(input.appleTeamName) }),
          ...(yield* autoBindProjectId),
        },
      });
    });

    // The key can never be downloaded again, so losing it here would leave a dead
    // key occupying one of the team's two slots.
    const rescuePath = `AuthKey_${key.id}.p8`;
    const created = yield* rescueUnstoredKey(store, {
      created: `APNs key ${key.id}`,
      files: [{ path: rescuePath, content: p8Pem }],
      reimport: `better-update credentials generate push-key --p8 ${rescuePath} --key-id ${key.id} --apple-team-id ${input.appleTeamIdentifier}`,
      toError: (message) => new AppleIdGenerateFailedError({ step: "store-apns-key", message }),
    });

    return {
      id: created.id,
      keyId: key.id,
      appleTeamIdentifier: input.appleTeamIdentifier,
      name: key.name,
    };
  });

export interface AppleIdApnsKeySummary {
  readonly developerPortalKeyId: string;
  readonly name: string;
  readonly canRevoke: boolean;
}

// List the team's APNs auth keys (filtered out of all portal keys — DeviceCheck,
// MusicKit, SIWA also live here). Used by the create-limit recovery + revoke picker.
export const listApnsKeysViaAppleId = (ctx: AppleUtils.RequestContext) =>
  Effect.gen(function* () {
    const keys = yield* wrap("apple-list-keys", async () => AppleUtils.Keys.getKeysAsync(ctx));
    // `services` is only populated by getKeyInfoAsync, so fetch detail per key.
    const detailed = yield* Effect.forEach(
      keys,
      (key) =>
        wrap("apple-get-key-info", async () =>
          AppleUtils.Keys.getKeyInfoAsync(ctx, { id: key.id }),
        ),
      { concurrency: 4 },
    );
    return detailed
      .filter((info) => info.services.some((service) => service.id === APNS_SERVICE_ID))
      .map(
        (info) =>
          ({
            developerPortalKeyId: info.id,
            name: info.name,
            canRevoke: info.canRevoke,
          }) satisfies AppleIdApnsKeySummary,
      );
  });

export const revokeApnsKeyViaAppleId = (
  ctx: AppleUtils.RequestContext,
  developerPortalKeyId: string,
) =>
  wrap("apple-revoke-key", async () =>
    AppleUtils.Keys.revokeKeyAsync(ctx, { id: developerPortalKeyId }),
  );

export interface RevokeLocalApnsKeyInput {
  readonly context: AppleUtils.RequestContext;
  /** Local server-row id of the stored push key. */
  readonly pushKeyId: string;
  /** Apple Developer Portal key id (the `.p8` key id) to revoke upstream. */
  readonly keyId: string;
  /** Revoke on Apple but keep the stored credential. */
  readonly keepLocal: boolean;
}

/**
 * Revoke an APNs key on Apple and (optionally) delete the stored copy. Only keys
 * still present on the portal are revoked. One already gone upstream is treated as
 * `revokedOnApple: false` and still deleted locally, so cleanup never wedges, but
 * only when the session is on the key's own team: the stored `.p8` cannot be
 * downloaded again.
 * Shared by the `revoke push-key` command and the interactive wizard.
 */
export const revokeLocalApnsKey = (api: ApiClient, input: RevokeLocalApnsKeyInput) =>
  Effect.gen(function* () {
    const { items } = yield* api.applePushKeys.list();
    const local = items.find((entry) => entry.id === input.pushKeyId);
    yield* requireDeletableStoredCopy(api, {
      credential: `Push key ${input.keyId}`,
      teamRowId: local?.appleTeamId,
      keepLocal: input.keepLocal,
    });
    const remoteKeys = yield* listApnsKeysViaAppleId(input.context);
    const present = remoteKeys.some((entry) => entry.developerPortalKeyId === input.keyId);
    yield* present
      ? revokeApnsKeyViaAppleId(input.context, input.keyId)
      : requireSessionOnTeam(api, {
          context: input.context,
          credential: `Push key ${input.keyId}`,
          teamRowId: local?.appleTeamId,
        });
    if (!input.keepLocal) {
      yield* api.applePushKeys.delete({ params: { id: input.pushKeyId } });
    }
    return {
      localId: input.pushKeyId,
      keyId: input.keyId,
      revokedOnApple: present,
      deletedLocally: !input.keepLocal,
    };
  });
