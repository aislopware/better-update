import { Conflict } from "@better-update/api";
import { Effect, Predicate, Result } from "effect";

import { openFromDownload } from "../../../application/credential-cipher";
import { resolveAppMeta } from "../../../application/resolve-app-meta";
import { requireSecretString } from "../../../lib/credential-secret";
import { asProjectType, detectProjectType } from "../../../lib/detect-project-type";
import { readEasProjectType } from "../../../lib/eas-json";
import { CredentialsJsonError } from "../../../lib/exit-codes";
import { readAppMeta, readExpoConfig } from "../../../lib/expo-config";
import { formatCause } from "../../../lib/format-error";
import { EMPTY_APP_META, readExpoConfigIfPresent, readProjectId } from "../../../lib/project-link";
import { pullFailure } from "./helpers";

import type { VaultSession } from "../../../application/credential-cipher";
import type { BuildProfile, Platform } from "../../../lib/build-profile";
import type { ApiClient } from "../../../services/api-client";
import type { PulledFile, PullError, PullRow } from "./helpers";

/** What every step of the pull needs to know about the run. */
export interface PullContext {
  readonly api: ApiClient;
  /** The linked project; without one only credentials bound to all projects or none are used. */
  readonly projectId: string | undefined;
  readonly profile: BuildProfile | undefined;
  /** Normalized `--keys-dir`, relative to the project root. */
  readonly keysDir: string;
  /** Whether a credentials.json exists, to say that it was left unchanged. */
  readonly hasCredentialsJson: boolean;
}

/** What one platform's selection found; `selection` is absent when there is nothing to pull. */
export interface Selected<Selection> {
  readonly selection?: Selection;
  readonly warnings: readonly string[];
}

/** One platform's downloaded files and its credentials.json section. */
export interface Pulled<Entry> {
  readonly entry: Entry;
  readonly files: readonly PulledFile[];
  readonly warnings: readonly string[];
}

/**
 * The linked project id, `undefined` in an unlinked directory. A config that exists but
 * does not load fails instead: the credentials would be picked as if there was no project.
 */
export const readLinkedProjectId = (projectRoot: string) =>
  readProjectId.pipe(
    Effect.catchTag("ProjectNotLinkedError", () =>
      readExpoConfigIfPresent(projectRoot).pipe(Effect.as(undefined)),
    ),
  );

/** Stands in for `--profile` when reading native files; it overrides nothing. */
const NO_PROFILE: BuildProfile = { name: "", environment: "" };

/**
 * The bundle id / package a build of `profile` would use, `undefined` when the project
 * names none for the platform. The profile's `env` is applied, since a dynamic Expo
 * config often switches the identifier on it.
 */
export const readAppIdentifier = (
  projectRoot: string,
  platform: Platform,
  profile: BuildProfile | undefined,
) =>
  Effect.gen(function* () {
    const projectType = yield* detectProjectType({
      projectRoot,
      override: asProjectType(yield* readEasProjectType(projectRoot)),
    });
    const expoAppMeta =
      projectType === "expo"
        ? yield* readExpoConfig(projectRoot, profile?.env).pipe(
            Effect.flatMap((config) => readAppMeta(config, platform)),
            // The config has no section for this platform.
            Effect.catchTag("BuildProfileError", () => Effect.succeed(EMPTY_APP_META)),
          )
        : undefined;
    const meta = yield* resolveAppMeta({
      projectType,
      platform,
      projectRoot,
      profile: profile ?? NO_PROFILE,
      expoAppMeta,
    }).pipe(Effect.catchTag("BuildProfileError", () => Effect.succeed(EMPTY_APP_META)));
    return platform === "ios" ? meta.bundleId : meta.androidPackage;
  });

/**
 * Stop while a vault rotation is pending, as a build does. The server refuses only the
 * resolve request, and a project without configured credentials never sends it.
 */
export const assertNoPendingRotation = (api: ApiClient) =>
  Effect.gen(function* () {
    const vault = yield* api.orgVault.get().pipe(
      // No vault yet: unlocking it explains the setup.
      Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
      Effect.mapError(pullFailure("read the vault state")),
    );
    if (vault?.rotationPending === true) {
      return yield* new Conflict({
        message:
          "Vault rotation pending: a recipient was removed. An admin must rotate the vault (`better-update credentials access rotate`) before credentials can be read.",
      });
    }
    return undefined;
  });

/** Decrypt a download and return its secret fields. */
export const openSecret = <Field extends string>(params: {
  readonly session: VaultSession;
  readonly credentialType: string;
  readonly downloaded: Parameters<typeof openFromDownload>[0]["downloaded"];
  readonly label: string;
  readonly fields: readonly Field[];
}): Effect.Effect<Readonly<Record<Field, string>>, CredentialsJsonError> =>
  openFromDownload(params).pipe(
    Effect.mapError(
      (cause) =>
        new CredentialsJsonError({
          message: `Failed to decrypt ${params.label}: ${formatCause(cause)}`,
        }),
    ),
    Effect.tap((secret) =>
      Effect.forEach(
        params.fields,
        (field) =>
          requireSecretString(
            secret,
            field,
            () =>
              new CredentialsJsonError({
                message: `Decrypted ${params.label} is missing "${field}".`,
              }),
          ),
        { discard: true },
      ),
    ),
    // eslint-disable-next-line typescript/no-unsafe-type-assertion -- every field was checked to be a string above
    Effect.map((secret) => secret as Readonly<Record<Field, string>>),
  );

export const pulledFile = (
  ctx: PullContext,
  name: string,
  row: Omit<PullRow, "path">,
  content: string | Uint8Array,
): PulledFile => ({
  row: { ...row, path: ctx.keysDir === "" ? name : `${ctx.keysDir}/${name}` },
  content,
});

/** A key this caller may not read, or that is gone: no reason to fail a pull that has no need for it. */
const isUnavailable = Predicate.or(Predicate.isTagged("Forbidden"), Predicate.isTagged("NotFound"));

/** Download an optional key; one that is not readable is left out with a warning. */
export const downloadOptionalKey = <Data, Err, Value, OpenErr>(
  params: {
    readonly id: string | undefined;
    readonly what: string;
    readonly download: (id: string) => Effect.Effect<Data, Err>;
  },
  open: (data: Data) => Effect.Effect<Value, OpenErr>,
): Effect.Effect<{ readonly value?: Value; readonly warning?: string }, PullError | OpenErr> =>
  Effect.gen(function* () {
    if (params.id === undefined) {
      return {};
    }
    const downloaded = yield* Effect.result(params.download(params.id));
    if (Result.isSuccess(downloaded)) {
      return { value: yield* open(downloaded.success) };
    }
    const cause = downloaded.failure;
    return isUnavailable(cause)
      ? { warning: `Left out the ${params.what} ${params.id}: ${formatCause(cause)}` }
      : yield* Effect.fail(pullFailure(`download the ${params.what}`)(cause));
  });
