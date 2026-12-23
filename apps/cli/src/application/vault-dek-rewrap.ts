import { Effect, Result } from "effect";
import { partition } from "es-toolkit";

import type { CredentialDekRef, EnvVar } from "@better-update/api";
import type { VaultKind } from "@better-update/credentials-crypto";

import { listAllEnvVars } from "../commands/env/helpers";
import { IdentityError } from "../lib/exit-codes";
import { attemptStep } from "./attempt-step";

import type { CliCredentialPlatform, CliCredentialType } from "../lib/credentials-manager";
import type { ApiClient } from "../services/api-client";

type StoredDek = typeof CredentialDekRef.Type;

/** A vault as opened on this device. */
interface OpenedVault {
  readonly kind: VaultKind;
  readonly version: number;
}

const VAULT_NAMES: Record<VaultKind, string> = {
  credentials: "credentials vault",
  env: "env vault",
};

const REVISION_LOOKUP_CONCURRENCY = 5;

const DELETE_ARGS: Record<
  Exclude<StoredDek["credentialType"], "envVarValue">,
  readonly [CliCredentialPlatform, CliCredentialType]
> = {
  // Mac certificates are in the same table, and this deletes either kind.
  appleDistributionCertificate: ["ios", "distribution-certificate"],
  applePushKey: ["ios", "push-key"],
  applePushCertificate: ["ios", "push-certificate"],
  applePayCertificate: ["ios", "apple-pay-certificate"],
  applePassTypeCertificate: ["ios", "pass-type-certificate"],
  ascApiKey: ["ios", "asc-api-key"],
  googleServiceAccountKey: ["android", "google-service-account-key"],
  androidUploadKeystore: ["android", "keystore"],
};

const describeCredential = (dek: StoredDek): readonly string[] => {
  if (dek.credentialType === "envVarValue") {
    return [];
  }
  const [platform, type] = DELETE_ARGS[dek.credentialType];
  return [
    `vault version ${String(dek.vaultVersion)}: better-update credentials delete ${dek.credentialId} --platform ${platform} --type ${type}`,
  ];
};

/** The variables that own these revisions: a revision id is shown nowhere else. */
const findOwners = (api: ApiClient, revisionIds: ReadonlySet<string>) =>
  Effect.gen(function* () {
    // `all` leaves out a global variable that a project overrides.
    const listed = yield* Effect.all([
      listAllEnvVars(api, { scope: "all" }),
      listAllEnvVars(api, { scope: "global" }),
    ]);
    const variables = [...new Map(listed.flat().map((item) => [item.id, item])).values()];
    const missing = new Set(revisionIds);
    const [current, others] = partition(
      variables,
      (item) => item.currentRevisionId !== null && missing.delete(item.currentRevisionId),
    );
    // One request a variable, so only for those with a history, until all are found.
    const earlier = yield* Effect.forEach(
      [...current, ...others].filter((item) => item.revisionCount > 1),
      (item) =>
        Effect.gen(function* () {
          if (missing.size === 0) {
            return [];
          }
          const { items } = yield* api["env-vars"].revisions({ params: { id: item.id } });
          const before = missing.size;
          for (const { id } of items) {
            missing.delete(id);
          }
          return missing.size < before ? [item] : [];
        }),
      { concurrency: REVISION_LOOKUP_CONCURRENCY },
    );
    return { owners: [...new Set([...current, ...earlier.flat()])], missing: missing.size };
  });

const describeOwner = (item: EnvVar): string =>
  item.projectId === null
    ? `${item.key} (${item.environment}, global): delete it on the organization's Environment variables page in the web console`
    : `in a directory linked to project ${item.projectId}: better-update env delete ${item.key} --environment ${item.environment}`;

const describeEnvValues = (api: ApiClient, deks: readonly StoredDek[]) =>
  Effect.gen(function* () {
    if (deks.length === 0) {
      return [];
    }
    const lookup = yield* attemptStep(
      findOwners(api, new Set(deks.map((dek) => dek.credentialId))),
    );
    const { owners, missing } = Result.getOrElse(lookup, () => ({
      owners: [],
      missing: deks.length,
    }));
    const versions = [...new Set(deks.map((dek) => dek.vaultVersion))].join(", ");
    return [
      ...owners.map((item) => `  ${describeOwner(item)}`),
      ...(missing === 0
        ? []
        : [
            `  ${String(missing)} environment variable value(s) whose variable could not be looked up: \`better-update env history <KEY>\` shows vault version ${versions} for it`,
          ]),
      "For an environment variable, delete the variable itself: a new value would keep the unreadable revision in its history. Save its current value first if you can still read it.",
    ];
  });

/**
 * Whether the vault changed after this device opened it, so another run may open
 * everything. Asked of the vault, because a row's version does not tell: the env
 * vault started at version 1 again when it was split off, and a value sealed
 * before that can carry a higher one. Read after the rows, or a rotation between
 * the two reads would make healthy rows look lost.
 */
const vaultMovedOn = (api: ApiClient, opened: OpenedVault, failed: readonly StoredDek[]) =>
  Effect.gen(function* () {
    const now = yield* api.orgVault.get();
    if (opened.kind === "env") {
      return now.envVaultVersion !== opened.version;
    }
    // Env values that were still listed here may have moved to their own vault.
    const envSplitOff =
      now.envVaultCutoverAt !== null && failed.some((dek) => dek.credentialType === "envVarValue");
    return envSplitOff || now.vaultVersion !== opened.version;
  });

const unreadableError = (api: ApiClient, vault: OpenedVault, failed: readonly StoredDek[]) =>
  Effect.gen(function* () {
    const name = VAULT_NAMES[vault.kind];
    if (yield* vaultMovedOn(api, vault, failed)) {
      return new IdentityError({
        message: `Another device changed the ${name} during this run. Run the command again.`,
      });
    }
    const envValues = failed.filter((dek) => dek.credentialType === "envVarValue");
    return new IdentityError({
      message: [
        `Cannot rotate the ${name}: ${String(failed.length)} stored secret(s) do not open with its current key (version ${String(vault.version)}). What was stored under another key, whatever its version number, cannot be recovered. Delete the following, run the rotation again, then store them again:`,
        ...failed.flatMap(describeCredential).map((line) => `  ${line}`),
        ...(yield* describeEnvValues(api, envValues)),
        ...(failed.some((dek) => dek.vaultVersion === vault.version)
          ? [
              "Some of them were stored under the current version and should open: try the rotation on another device with vault access before you delete those.",
            ]
          : []),
      ].join("\n"),
    });
  });

/**
 * Re-wrap the DEK of every stored secret for a rotation. The server takes a
 * rotation only when it covers them all, so one that does not open blocks the
 * whole organization until it is deleted: the failure names each of them.
 */
export const rewrapStoredDeks = <Update>(args: {
  readonly api: ApiClient;
  readonly vault: OpenedVault;
  readonly deks: readonly StoredDek[];
  /** Throws when the DEK does not open. */
  readonly rewrap: (dek: StoredDek) => Update;
}) =>
  Effect.gen(function* () {
    const [updates, failed] = yield* Effect.partition(args.deks, (dek) =>
      Effect.try({ try: () => args.rewrap(dek), catch: () => dek }),
    );
    if (failed.length > 0) {
      return yield* yield* unreadableError(args.api, args.vault, failed);
    }
    return updates;
  });
