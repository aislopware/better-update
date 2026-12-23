import { BULK_IMPORT_MAX_ENTRIES } from "@better-update/api";
import { Console, Effect } from "effect";
import { chunk, sumBy } from "es-toolkit";

import { openFromDownload, sealForUpload } from "../application/credential-cipher";
import { openEnvVaultSessionInteractive } from "../application/env-vault-access";
import { wrapUnlessAuthError } from "./auth-errors";
import { requireSecretString } from "./credential-secret";
import { EnvExportError, PartialCompletionError } from "./exit-codes";
import { formatCause } from "./format-error";
import { printHuman } from "./output";
import { OutputMode } from "./output-mode";
import { runInOrder } from "./run-in-order";

import type { VaultSession } from "../application/credential-cipher";
import type { ApiClient } from "../services/api-client";
import type { AuthRequiredError } from "./exit-codes";

// Any of the org's environments (built-in or user-defined); the server is the
// source of truth, so the CLI only format-checks names.
type EnvironmentName = string;

const ENVIRONMENT_NAME_PATTERN = /^[a-z][a-z0-9-]*$/u;

/**
 * A sealed env var as the export endpoint returns it: the opaque value envelope
 * (`id` = the AAD credentialId) plus the plaintext metadata the CLI re-checks on
 * decrypt. Values are end-to-end encrypted; only the CLI (holding the org vault
 * key) can decrypt them. The index signature keeps it assignable to
 * `openFromDownload`'s `CredentialEnvelope & Record<string, unknown>`.
 */
export interface SealedEnvVar {
  readonly key: string;
  readonly environment: EnvironmentName;
  readonly visibility: "plaintext" | "sensitive";
  readonly id: string;
  readonly ciphertext: string;
  readonly wrappedDek: string;
  readonly vaultVersion: number;
  readonly [extra: string]: unknown;
}

export interface DecryptedEnvVar {
  readonly key: string;
  readonly value: string;
  readonly visibility: "plaintext" | "sensitive";
}

const coerceEnvironment = (raw: string): EnvironmentName | undefined =>
  ENVIRONMENT_NAME_PATTERN.test(raw) && raw.length <= 64 ? raw : undefined;

/** Decrypt one sealed env var value, re-checking the sealed metadata against the row. */
export const decryptEnvVarValue = (
  session: VaultSession,
  item: SealedEnvVar,
): Effect.Effect<string, EnvExportError> =>
  openFromDownload({ session, credentialType: "envVarValue", downloaded: item }).pipe(
    Effect.mapError(
      (cause) =>
        new EnvExportError({
          message: `Failed to decrypt env var "${item.key}": ${cause.message}`,
        }),
    ),
    Effect.flatMap((secret) =>
      requireSecretString(
        secret,
        "value",
        () =>
          new EnvExportError({ message: `Decrypted env var "${item.key}" is missing its value.` }),
      ),
    ),
  );

/** Decrypt a batch of sealed env vars into plaintext key/value/visibility entries. */
export const decryptEnvVars = (
  session: VaultSession,
  items: readonly SealedEnvVar[],
): Effect.Effect<readonly DecryptedEnvVar[], EnvExportError> =>
  Effect.forEach(
    items,
    (item) =>
      Effect.map(decryptEnvVarValue(session, item), (value) => ({
        key: item.key,
        value,
        visibility: item.visibility,
      })),
    { concurrency: 8 },
  );

/**
 * Export and decrypt every env var for a project + environment, in key order.
 * Skips unlocking the vault when the project has no variables; otherwise unlocks
 * once and decrypts every value locally (the server never sees plaintext).
 */
export const exportDecryptedEnvVars = (
  api: ApiClient,
  projectId: string,
  environment: EnvironmentName,
): Effect.Effect<
  readonly DecryptedEnvVar[],
  AuthRequiredError | EnvExportError,
  Effect.Services<ReturnType<typeof openEnvVaultSessionInteractive>>
> =>
  Effect.gen(function* () {
    const result = yield* api["env-vars"].export({ query: { projectId, environment } }).pipe(
      Effect.mapError(
        wrapUnlessAuthError(
          (cause) =>
            new EnvExportError({
              message: `Failed to export environment variables for "${environment}": ${String(cause)}`,
            }),
        ),
      ),
    );
    if (result.items.length === 0) {
      return [];
    }
    const session = yield* openEnvVaultSessionInteractive(api).pipe(
      Effect.mapError(
        wrapUnlessAuthError(
          (cause) =>
            new EnvExportError({
              message: `Could not unlock the credential vault to decrypt environment variables: ${formatCause(cause)}`,
            }),
        ),
      ),
    );
    return yield* decryptEnvVars(session, result.items);
  });

export interface PullEnvVarsOptions {
  readonly projectId: string;
  readonly environment: string;
}

const describeLoaded = (environment: string, items: readonly DecryptedEnvVar[]): string =>
  items.length === 0
    ? `No environment variables found for the "${environment}" environment.`
    : `Environment variables loaded from the "${environment}" environment: ${items
        .map((item) => item.key)
        .join(", ")}`;

const toEnvironment = (items: readonly DecryptedEnvVar[]): Record<string, string> =>
  Object.fromEntries(items.map((item) => [item.key, item.value]));

/**
 * Pull + decrypt environment variables flattened into a key/value map for
 * injection into a build/subprocess. Reports which variables were loaded (names
 * only — values stay secret) so users can see what the server contributed.
 */
export const pullEnvVars = (
  api: ApiClient,
  { projectId, environment }: PullEnvVarsOptions,
): Effect.Effect<
  Record<string, string>,
  AuthRequiredError | EnvExportError,
  OutputMode | Effect.Services<ReturnType<typeof openEnvVaultSessionInteractive>>
> =>
  Effect.gen(function* () {
    const validated = coerceEnvironment(environment);
    if (!validated) {
      return yield* new EnvExportError({
        message: `Invalid environment "${environment}": must be lowercase letters, digits, and hyphens, starting with a letter.`,
      });
    }
    const items = yield* exportDecryptedEnvVars(api, projectId, validated);
    yield* printHuman(describeLoaded(validated, items));
    return toEnvironment(items);
  });

/**
 * {@link pullEnvVars} for a wrapped command. It reports on stderr, because stdout is the
 * command's own. Best effort: when the variables cannot be loaded (an expired login, no
 * vault access) it says so, and the command runs without them.
 */
export const pullEnvVarsForCommand = (
  api: ApiClient,
  { projectId, environment }: PullEnvVarsOptions,
): Effect.Effect<
  Record<string, string>,
  never,
  OutputMode | Effect.Services<ReturnType<typeof openEnvVaultSessionInteractive>>
> =>
  Effect.gen(function* () {
    const items = yield* exportDecryptedEnvVars(api, projectId, environment);
    const mode = yield* OutputMode;
    if (!mode.json) {
      yield* Console.error(describeLoaded(environment, items));
    }
    return toEnvironment(items);
  }).pipe(
    Effect.catch((error) =>
      Console.error(
        `Warning: running without the "${environment}" environment variables: ${error.message}`,
      ).pipe(Effect.as({})),
    ),
  );

export interface EnvEntryInput {
  readonly key: string;
  readonly value: string;
  readonly visibility: "plaintext" | "sensitive";
}

interface BulkImportCounts {
  readonly created: number;
  readonly updated: number;
  readonly skipped: number;
}

const savedCount = (results: readonly BulkImportCounts[]): number =>
  sumBy(results, (result) => result.created + result.updated);

/**
 * Seal each entry for every target environment and bulk-upsert them, in as many
 * requests as the server's limit needs. Unlocks the vault once; the server stores only
 * the sealed envelopes (never the plaintext). `skipped` counts repeated keys.
 */
export const uploadEnvVars = (
  api: ApiClient,
  params: {
    readonly scope: "project" | "global";
    readonly projectId: string | undefined;
    readonly environments: readonly EnvironmentName[];
    readonly entries: readonly EnvEntryInput[];
  },
) =>
  Effect.gen(function* () {
    const session = yield* openEnvVaultSessionInteractive(api);
    // The last value of a repeated key wins. The server would do the same, but only
    // within one request: split over two, the key would get a revision for each.
    const entries = [...new Map(params.entries.map((entry) => [entry.key, entry])).values()];
    const repeated = (params.entries.length - entries.length) * params.environments.length;
    const pairs = params.environments.flatMap((environment) =>
      entries.map((entry) => ({ entry, environment })),
    );
    const sealed = yield* Effect.forEach(
      pairs,
      ({ entry, environment }) =>
        Effect.map(
          sealForUpload({
            session,
            credentialType: "envVarValue",
            metadata: { key: entry.key, environment },
            secret: { value: entry.value },
          }),
          (envelope) => ({
            key: entry.key,
            environment,
            visibility: entry.visibility,
            value: {
              id: envelope.id,
              ciphertext: envelope.ciphertext,
              wrappedDek: envelope.wrappedDek,
              vaultVersion: envelope.vaultVersion,
              // Name the vault this value is sealed under so the server can reject a
              // cross-vault write (e.g. an un-upgraded CLI post-cutover).
              vaultKind: session.vaultKind,
            },
          }),
        ),
      { concurrency: 8 },
    );
    const describeSaved = (saved: readonly BulkImportCounts[]): string =>
      `${String(savedCount(saved))} of ${String(sealed.length)} values were saved. ` +
      "Run the command again to finish; it is safe to repeat.";
    const results = yield* runInOrder({
      items: chunk(sealed, BULK_IMPORT_MAX_ENTRIES),
      runOne: (batch, markLive: (live: BulkImportCounts) => Effect.Effect<void>) =>
        api["env-vars"]
          .bulkImport({
            payload: {
              scope: params.scope,
              ...(params.projectId === undefined ? {} : { projectId: params.projectId }),
              entries: batch,
            },
          })
          .pipe(Effect.tap(markLive)),
      onPartial: ({ live, error }) => {
        const detail = describeSaved(live);
        return new PartialCompletionError({
          message: `${formatCause(error)}\n${detail}`,
          failure: error,
          data: { saved: savedCount(live), total: sealed.length },
          detail,
        });
      },
      describeLive: describeSaved,
    });
    return {
      created: sumBy(results, (result) => result.created),
      updated: sumBy(results, (result) => result.updated),
      skipped: repeated + sumBy(results, (result) => result.skipped),
    };
  });
