import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import type { FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { isAuthError, wrapUnlessAuthError } from "../../../lib/auth-errors";
import { exitCodeOverrides } from "../../../lib/command-errors";
import { readCredentialsJson, resolveCredentialPath } from "../../../lib/credentials-json";
import { uploadCredential } from "../../../lib/credentials-manager";
import { CredentialsJsonError, PartialCompletionError } from "../../../lib/exit-codes";
import { formatCause } from "../../../lib/format-error";
import { printHuman, printHumanTable } from "../../../lib/output";
import { runCommand } from "../../../lib/run-command";
import { apiClient } from "../../../services/api-client";
import { CliRuntime } from "../../../services/cli-runtime";

import type { CredentialsJson } from "../../../lib/credentials-json";
import type { AuthRequiredError } from "../../../lib/exit-codes";
import type { OutputMode } from "../../../lib/output-mode";
import type { PromptServices } from "../../../lib/prompts";
import type { ApiClient } from "../../../services/api-client";
import type { DeviceUnlockMemo } from "../../../services/device-unlock-memo";
import type { IdentityStore } from "../../../services/identity-store";
import type { SyncRow } from "./helpers";

/** Services the credential-sealing upload path pulls in beyond the filesystem. */
type PushRequirements =
  | FileSystem.FileSystem
  | ChildProcessSpawner.ChildProcessSpawner
  | CliRuntime
  | DeviceUnlockMemo
  | IdentityStore
  | OutputMode
  | PromptServices;

const uploadFailure = (label: string) =>
  wrapUnlessAuthError(
    (cause) =>
      new CredentialsJsonError({ message: `Failed to upload ${label}: ${formatCause(cause)}` }),
  );

interface PushTarget {
  readonly api: ApiClient;
  readonly projectRoot: string;
  /** One entry per finished upload, added at once so a later failure can count them. */
  readonly rows: SyncRow[];
}

/**
 * A login refused after some uploads finished: still exit 3, but logging in and
 * running the command again would upload those credentials a second time.
 */
const keepUploads =
  (rows: readonly SyncRow[]) =>
  <Err>(error: Err): Err | PartialCompletionError =>
    rows.length > 0 && isAuthError(error)
      ? new PartialCompletionError({
          message: error.message,
          failure: error,
          data: { pushed: rows.length, items: rows },
          detail: `Already uploaded: ${rows.map((row) => `${row.type} (${row.id})`).join(", ")}. Another push sends these again.`,
        })
      : error;

const pushIos = (
  { api, projectRoot, rows }: PushTarget,
  ios: NonNullable<CredentialsJson["ios"]>,
): Effect.Effect<void, AuthRequiredError | CredentialsJsonError, PushRequirements> =>
  Effect.gen(function* () {
    const distResult = yield* uploadCredential(api, {
      platform: "ios",
      type: "distribution-certificate",
      name: "credentials.json: distribution certificate",
      filePath: resolveCredentialPath(projectRoot, ios.distributionCertificate.path),
      password: ios.distributionCertificate.password,
    }).pipe(Effect.mapError(uploadFailure("iOS distribution certificate")));
    rows.push({
      type: "ios:distribution-certificate",
      path: ios.distributionCertificate.path,
      status: "uploaded",
      id: distResult.id,
    });

    // The main app's profile first, then one per app extension.
    const profiles = [
      { path: ios.provisioningProfilePath, label: "provisioning profile" },
      ...(ios.additionalProvisioningProfiles ?? []).map((extra) => ({
        path: extra.path,
        label: `provisioning profile for ${extra.bundleIdentifier}`,
      })),
    ];
    for (const profile of profiles) {
      const profileResult = yield* uploadCredential(api, {
        platform: "ios",
        type: "provisioning-profile",
        name: `credentials.json: ${profile.label}`,
        filePath: resolveCredentialPath(projectRoot, profile.path),
      }).pipe(Effect.mapError(uploadFailure(`iOS ${profile.label}`)));
      rows.push({
        type: "ios:provisioning-profile",
        path: profile.path,
        status: "uploaded",
        id: profileResult.id,
      });
    }

    if (ios.pushKey) {
      const pushResult = yield* uploadCredential(api, {
        platform: "ios",
        type: "push-key",
        name: "credentials.json: push key",
        filePath: resolveCredentialPath(projectRoot, ios.pushKey.path),
        keyId: ios.pushKey.keyId,
        appleTeamIdentifier: ios.pushKey.teamId,
      }).pipe(Effect.mapError(uploadFailure("iOS push key")));
      rows.push({
        type: "ios:push-key",
        path: ios.pushKey.path,
        status: "uploaded",
        id: pushResult.id,
      });
    }

    if (ios.ascApiKey) {
      const ascResult = yield* uploadCredential(api, {
        platform: "ios",
        type: "asc-api-key",
        name: "credentials.json: asc api key",
        filePath: resolveCredentialPath(projectRoot, ios.ascApiKey.path),
        keyId: ios.ascApiKey.keyId,
        ...compact({ issuerId: ios.ascApiKey.issuerId }),
      }).pipe(Effect.mapError(uploadFailure("iOS ASC API key")));
      rows.push({
        type: "ios:asc-api-key",
        path: ios.ascApiKey.path,
        status: "uploaded",
        id: ascResult.id,
      });
    }
  });

const pushAndroid = (
  { api, projectRoot, rows }: PushTarget,
  android: NonNullable<CredentialsJson["android"]>,
): Effect.Effect<void, AuthRequiredError | CredentialsJsonError, PushRequirements> =>
  Effect.gen(function* () {
    const keystoreResult = yield* uploadCredential(api, {
      platform: "android",
      type: "keystore",
      name: "credentials.json: keystore",
      filePath: resolveCredentialPath(projectRoot, android.keystore.keystorePath),
      password: android.keystore.keystorePassword,
      keyAlias: android.keystore.keyAlias,
      keyPassword: android.keystore.keyPassword,
    }).pipe(Effect.mapError(uploadFailure("Android keystore")));
    rows.push({
      type: "android:keystore",
      path: android.keystore.keystorePath,
      status: "uploaded",
      id: keystoreResult.id,
    });

    if (android.googleServiceAccountKey) {
      const gsaResult = yield* uploadCredential(api, {
        platform: "android",
        type: "google-service-account-key",
        name: "credentials.json: google service account",
        filePath: resolveCredentialPath(projectRoot, android.googleServiceAccountKey.path),
      }).pipe(Effect.mapError(uploadFailure("Google Service Account key")));
      rows.push({
        type: "android:google-service-account-key",
        path: android.googleServiceAccountKey.path,
        status: "uploaded",
        id: gsaResult.id,
      });
    }
  });

interface PushArgs {
  readonly platform: "all" | "android" | "ios";
}

export const runPush = (args: PushArgs) =>
  Effect.gen(function* () {
    const api = yield* apiClient;
    const runtime = yield* CliRuntime;
    const projectRoot = yield* runtime.cwd;
    const data = yield* readCredentialsJson(projectRoot);

    const rows: SyncRow[] = [];
    const target = { api, projectRoot, rows };
    yield* Effect.gen(function* () {
      if ((args.platform === "all" || args.platform === "ios") && data.ios) {
        yield* pushIos(target, data.ios);
      }
      if ((args.platform === "all" || args.platform === "android") && data.android) {
        yield* pushAndroid(target, data.android);
      }
    }).pipe(Effect.mapError(keepUploads(rows)));

    if (rows.length === 0) {
      yield* printHuman(`No ${args.platform} entries found in credentials.json.`);
      return { pushed: 0, items: [] as readonly SyncRow[] };
    }
    yield* printHumanTable(
      ["Type", "Path", "Status", "ID"],
      rows.map((row) => [row.type, row.path, row.status, row.id]),
    );
    return { pushed: rows.length, items: rows };
  });

export const pushCommand = Command.make(
  "push",
  {
    platform: Flag.Literals("platform", ["ios", "android", "all"]).pipe(
      Flag.withDescription("Limit to a single platform"),
      Flag.withDefault("all"),
    ),
  },
  (args) => runPush(args).pipe(runCommand({ json: "value" })),
).pipe(
  Command.withDescription("Upload credentials.json contents to the better-update server"),
  Command.provide(exitCodeOverrides({ CredentialValidationError: 5 })),
);
