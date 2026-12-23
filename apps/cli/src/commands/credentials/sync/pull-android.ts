import { fromBase64 } from "@better-update/encoding";
import { compact, toOptional } from "@better-update/type-guards";
import { Effect } from "effect";

import { decryptResolveSecret } from "../../../lib/build-credential-decrypt";
import { keystoreChoice } from "../../../lib/credential-choices";
import { CredentialsJsonError } from "../../../lib/exit-codes";
import { chooseCandidate, pickOptionalKey, projectCandidates } from "./candidates";
import { pullFailure } from "./helpers";
import { downloadOptionalKey, openSecret, pulledFile } from "./pull-context";

import type { VaultSession } from "../../../application/credential-cipher";
import type { AndroidCredentialsEntry } from "../../../lib/credentials-json";
import type { ApiClient } from "../../../services/api-client";
import type { Pulled, PullContext, Selected } from "./pull-context";

type ResolvedBuildCredentials = Effect.Success<
  ReturnType<ApiClient["buildCredentials"]["resolve"]>
>;
type ResolvedKeystore = Extract<
  ResolvedBuildCredentials,
  { readonly platform: "android" }
>["keystore"];

interface AndroidSelection {
  readonly packageName: string | undefined;
  readonly keystoreId: string;
  /** What the project's configuration resolved to; absent for a keystore taken from the list. */
  readonly resolved?: ResolvedKeystore;
  readonly googleServiceAccountKeyId: string | undefined;
}

/** The credential groups registered for the package in this project, the default one first. */
const listGroups = (ctx: PullContext, packageName: string | undefined) =>
  Effect.gen(function* () {
    if (ctx.projectId === undefined || packageName === undefined) {
      return [];
    }
    const apps = yield* ctx.api.androidApplicationIdentifiers.list({
      params: { projectId: ctx.projectId },
    });
    const app = apps.items.find((item) => item.packageName === packageName);
    if (app === undefined) {
      return [];
    }
    const groups = yield* ctx.api.androidBuildCredentials.list({
      params: { applicationIdentifierId: app.id },
    });
    return groups.items;
  }).pipe(Effect.mapError(pullFailure("list the Android build credentials")));

const resolveConfigured = (ctx: PullContext, projectId: string, packageName: string) =>
  Effect.gen(function* () {
    const resolved = yield* ctx.api.buildCredentials
      .resolve({
        params: { projectId },
        payload: {
          platform: "android",
          applicationIdentifier: packageName,
          ...compact({ buildProfile: ctx.profile?.name }),
        },
      })
      .pipe(
        Effect.mapError(
          pullFailure(`resolve the Android credentials configured for ${packageName}`),
        ),
      );
    if (resolved.platform !== "android") {
      return yield* new CredentialsJsonError({
        message: `The server returned non-Android credentials for ${packageName}.`,
      });
    }
    return resolved.keystore;
  });

/** The only keystore this project may use, or the picked one; `undefined` when it has none. */
const selectKeystore = (ctx: PullContext, packageName: string | undefined) =>
  Effect.gen(function* () {
    const { items } = yield* ctx.api.androidUploadKeystores
      .list()
      .pipe(Effect.mapError(pullFailure("list the keystores")));
    const candidates = projectCandidates(items, ctx.projectId, (item) => item);
    return candidates.length === 0
      ? undefined
      : yield* chooseCandidate({
          platform: "android",
          what: `keystores for ${packageName ?? "this project"}`,
          candidates,
          describe: (item) => ({ ids: item.id, name: keystoreChoice(item).label }),
          hasCredentialsJson: ctx.hasCredentialsJson,
        });
  });

const selectGoogleKey = (ctx: PullContext) =>
  ctx.api.googleServiceAccountKeys.list().pipe(
    Effect.mapError(pullFailure("list the Google service account keys")),
    Effect.map(({ items }) => {
      const usable = projectCandidates(items, ctx.projectId, (item) => item);
      return pickOptionalKey({
        what: "Google service account key",
        usable,
        matching: usable,
        describe: (item) => item.clientEmail,
        bindFlag: "--platform android --bind-fcm-gsa",
      });
    }),
  );

/**
 * Which Android credentials belong to this project: the ones its package is configured
 * with, as in a build, else the single keystore available to it.
 */
export const selectAndroid = (ctx: PullContext, packageName: string | undefined) =>
  Effect.gen(function* () {
    const groups = yield* listGroups(ctx, packageName);
    const resolved =
      ctx.projectId !== undefined &&
      packageName !== undefined &&
      groups.some((group) => group.androidUploadKeystoreId !== null)
        ? yield* resolveConfigured(ctx, ctx.projectId, packageName)
        : undefined;
    const keystoreId = resolved?.id ?? (yield* selectKeystore(ctx, packageName))?.id;
    if (keystoreId === undefined) {
      return {
        warnings: ["No Android keystore is available to this project; Android was skipped."],
      } satisfies Selected<AndroidSelection>;
    }

    // The group the keystore came from: several groups can share one keystore.
    const sources = groups.filter((group) => group.androidUploadKeystoreId === keystoreId);
    const group =
      sources.find((item) => item.name === ctx.profile?.name) ?? sources.at(0) ?? groups.at(0);
    const boundKeyId =
      group?.googleServiceAccountKeyForSubmissionsId ?? group?.googleServiceAccountKeyForFcmV1Id;
    const googleKey =
      toOptional(boundKeyId) === undefined
        ? yield* selectGoogleKey(ctx)
        : { id: toOptional(boundKeyId), warning: undefined };
    return {
      selection: {
        packageName,
        keystoreId,
        ...compact({ resolved }),
        googleServiceAccountKeyId: googleKey.id,
      },
      warnings: googleKey.warning === undefined ? [] : [googleKey.warning],
    } satisfies Selected<AndroidSelection>;
  });

const KEYSTORE = {
  credentialType: "keystore",
  label: "keystore",
  fields: ["keystoreBase64", "keystorePassword", "keyPassword"],
} as const;

const openKeystore = (
  ctx: PullContext,
  session: VaultSession,
  { keystoreId, resolved }: AndroidSelection,
) =>
  resolved === undefined
    ? ctx.api.androidUploadKeystores.download({ params: { id: keystoreId } }).pipe(
        Effect.mapError(pullFailure("download the keystore")),
        Effect.flatMap((downloaded) =>
          openSecret({ session, downloaded, ...KEYSTORE }).pipe(
            Effect.map((secret) => ({ ...secret, keyAlias: downloaded.keyAlias })),
          ),
        ),
      )
    : decryptResolveSecret({
        session,
        credentialType: KEYSTORE.credentialType,
        credentialId: keystoreId,
        envelope: resolved,
        fields: KEYSTORE.fields,
        hint: "Ask an org admin to check this device's vault access.",
      }).pipe(Effect.map((secret) => ({ ...secret, keyAlias: resolved.keyAlias })));

export const downloadAndroid = (
  ctx: PullContext,
  session: VaultSession,
  selection: AndroidSelection,
) =>
  Effect.gen(function* () {
    const app = compact({ appId: selection.packageName });
    const [keystore, google] = yield* Effect.all(
      [
        openKeystore(ctx, session, selection),
        downloadOptionalKey(
          {
            id: selection.googleServiceAccountKeyId,
            what: "Google service account key",
            download: (id) => ctx.api.googleServiceAccountKeys.download({ params: { id } }),
          },
          (downloaded) =>
            openSecret({
              session,
              credentialType: "google-service-account-key",
              downloaded,
              label: "Google service account key",
              fields: ["json"],
            }).pipe(
              Effect.map(({ json }) =>
                pulledFile(
                  ctx,
                  `${downloaded.id}-gsa.json`,
                  { type: "android:google-service-account-key", id: downloaded.id, ...app },
                  json,
                ),
              ),
            ),
        ),
      ],
      { concurrency: "unbounded" },
    );
    const keystoreFile = pulledFile(
      ctx,
      `${selection.keystoreId}.keystore`,
      { type: "android:keystore", id: selection.keystoreId, ...app },
      fromBase64(keystore.keystoreBase64),
    );
    const googleFile = google.value;
    return {
      entry: {
        keystore: {
          keystorePath: keystoreFile.row.path,
          keystorePassword: keystore.keystorePassword,
          keyAlias: keystore.keyAlias,
          keyPassword: keystore.keyPassword,
        },
        ...compact({
          googleServiceAccountKey:
            googleFile === undefined ? undefined : { path: googleFile.row.path },
        }),
      },
      files: googleFile === undefined ? [keystoreFile] : [keystoreFile, googleFile],
      warnings: google.warning === undefined ? [] : [google.warning],
    } satisfies Pulled<AndroidCredentialsEntry>;
  });
