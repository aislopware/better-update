import { Effect, Result } from "effect";
import { Command, Flag } from "effect/cli";

import type { UserEncryptionKey } from "@better-update/api";

import { attemptStep } from "../../application/attempt-step";
import { getActiveOrgId } from "../../application/credential-cipher";
import { orgHasCutOver, unlockEnvVaultKeyInteractive } from "../../application/env-vault-access";
import { rotateEnvVault } from "../../application/env-vault-rotation";
import { activeRecipient } from "../../application/identity";
import { findRecoveryKey, mintRecoveryKey, recoverVaults } from "../../application/vault-recovery";
import {
  currentVaultHolders,
  rotateVaultTo,
  toRotationRecipient,
} from "../../application/vault-rotation";
import { IdentityError, PartialCompletionError } from "../../lib/exit-codes";
import { formatCause } from "../../lib/format-error";
import { printHuman, printHumanKeyValue } from "../../lib/output";
import { optionalFlag, yesFlag } from "../../lib/params";
import { promptPassword } from "../../lib/prompts";
import { runCommand } from "../../lib/run-command";
import { printWarn } from "../../lib/warning-style";
import { apiClient } from "../../services/api-client";
import { confirmRecipients, unlockVaultInteractively } from "./vault-session";

import type { VaultRecovery, VaultRestore } from "../../application/vault-recovery";

/** Masked, unlike the id and fingerprint prompts: this key opens every vault. */
const resolveRecoveryKey = (flag: string | undefined) => {
  const value = flag?.trim();
  return value === undefined || value.length === 0
    ? promptPassword("Paste the offline recovery private key (AGE-SECRET-KEY-…):").pipe(
        Effect.map((answer) => answer.trim()),
      )
    : Effect.succeed(value);
};

const hasAccess = (outcome: Result.Result<VaultRestore, unknown>): boolean =>
  Result.isSuccess(outcome) && outcome.success !== "superseded";

const failureOf = (outcome: Result.Result<VaultRestore, unknown> | undefined) =>
  outcome !== undefined && Result.isFailure(outcome) ? [outcome.failure] : [];

/** Say what the recovery key opened. A half that failed fails the command, after the other half is reported. */
const reportRecovery = (
  { credentials, env }: VaultRecovery,
  own: Pick<UserEncryptionKey, "id" | "label">,
) =>
  Effect.gen(function* () {
    const recovered = hasAccess(credentials);
    // Without a vault of their own, env values open with the credentials vault.
    const envRecovered = env === undefined ? recovered : hasAccess(env);
    const missing = recovered ? "env" : "credentials";
    const result = { recovered, envRecovered, keyId: own.id, label: own.label };
    if (recovered) {
      yield* printHuman(`This device (${own.label}) has access to the credentials vault.`);
    }
    if (env !== undefined && envRecovered) {
      yield* printHuman(`This device (${own.label}) has access to the env vault.`);
    }

    const failures = [...failureOf(credentials), ...failureOf(env)];
    if (failures.length > 0) {
      const [failure] = failures;
      if (!recovered && !envRecovered) {
        return yield* Effect.fail(failure);
      }
      const detail = `The ${missing} vault was not recovered. Run \`better-update credentials access recover\` again to finish.`;
      return yield* new PartialCompletionError({
        message: `${formatCause(failure)}\n${detail}`,
        failure,
        data: result,
        detail,
      });
    }
    if (!recovered && !envRecovered) {
      return yield* new IdentityError({
        message:
          "This recovery key no longer opens the organization's vaults: a newer recovery key replaced it.",
      });
    }
    if (recovered !== envRecovered) {
      yield* printWarn(
        `This recovery key does not open the ${missing} vault. If you kept another recovery key, run this command with it. Otherwise ask an admin who still has access to that vault.`,
      );
    }
    return result;
  });

export const recoverCommand = Command.make(
  "recover",
  {
    key: Flag.String("key").pipe(
      Flag.withDescription(
        "The offline recovery private key (AGE-SECRET-KEY-…); prompted, hidden, if omitted. The flag leaves it in your shell history",
      ),
      optionalFlag,
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const recipient = yield* activeRecipient;
      const { items } = yield* api.userEncryptionKeys.list();
      const own = items.find((key) => key.publicKey === recipient.publicKey);
      if (own === undefined) {
        return yield* new IdentityError({
          message:
            "This device's encryption key is not registered. Run `better-update credentials identity register` first.",
        });
      }
      const recoveryPrivateKey = yield* resolveRecoveryKey(args.key);
      const recovery = yield* findRecoveryKey(items, recoveryPrivateKey);

      const outcome = yield* recoverVaults({ api, recovery, recoveryPrivateKey, own });
      return yield* reportRecovery(outcome, own);
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Restore this device's access to both vaults, credentials and env, with the offline recovery private key",
  ),
);

const recoveryRotateHandler = Effect.fn(
  function* (args: { readonly yes: boolean }) {
    const api = yield* apiClient;
    const holders = yield* currentVaultHolders(api);
    const envCutOver = yield* orgHasCutOver(api);
    const surviving = holders.credentials.filter((key) => key.kind !== "recovery");
    const listed = [...surviving, ...holders.env.filter((key) => key.kind !== "recovery")];
    yield* confirmRecipients([...new Map(listed.map((key) => [key.id, key])).values()], args.yes);
    // Everything that can fail on this device comes before the registration, which
    // cannot be undone.
    yield* unlockVaultInteractively(api);
    if (envCutOver) {
      yield* unlockEnvVaultKeyInteractive(api, yield* getActiveOrgId(api));
    }

    // Every old recovery recipient is dropped; the new one takes its place.
    const recovery = yield* mintRecoveryKey(api);
    const rotated = yield* rotateVaultTo({
      api,
      recipients: [
        ...surviving.map(toRotationRecipient),
        { userEncryptionKeyId: recovery.id, publicKey: recovery.publicKey },
      ],
    });

    // From here on the old key is dead for credentials, so show the new one before
    // anything else can fail.
    yield* printHumanKeyValue([
      ["New recovery fingerprint", recovery.fingerprint],
      ["Vault version", String(rotated.vaultVersion)],
    ]);
    yield* printHuman(
      "Store this offline recovery private key safely — it is shown once and never again:",
    );
    yield* printHuman(recovery.privateKey);
    const result = {
      fingerprint: recovery.fingerprint,
      vaultVersion: rotated.vaultVersion,
      // Shown once: JSON consumers must capture this now (mirrors human output).
      privateKey: recovery.privateKey,
    };
    if (!envCutOver) {
      return { ...result, envRotated: false };
    }

    const env = yield* attemptStep(
      rotateEnvVault(api, {
        replaceRecovery: {
          recipientKind: "recovery",
          recipientId: recovery.id,
          recipient: recovery.publicKey,
        },
      }),
    );
    if (Result.isFailure(env)) {
      const detail =
        "The new recovery key covers credentials only: the env vault still opens with the OLD recovery key, so keep that one too. " +
        "Run `better-update credentials access recovery rotate` again to finish; it prints another new key, which replaces both.";
      return yield* new PartialCompletionError({
        message: `${formatCause(env.failure)}\n${detail}`,
        failure: env.failure,
        data: { ...result, envRotated: false },
        detail,
      });
    }
    yield* printHuman(
      `Rotated the env vault to version ${String(env.success.envVaultVersion)}. The old recovery key opens neither vault.`,
    );
    return { ...result, envRotated: true, envVaultVersion: env.success.envVaultVersion };
  },
  runCommand({ json: "value" }),
);

const recoveryRotateCommand = Command.make(
  "rotate",
  {
    yes: yesFlag("Skip the out-of-band fingerprint confirmation prompt"),
  },
  recoveryRotateHandler,
).pipe(
  Command.withDescription(
    "Mint a new offline recovery key and rotate both vaults, credentials and env, revoking the old one (admin)",
  ),
);

export const recoveryCommand = Command.make("recovery", {}, () =>
  recoveryRotateHandler({ yes: false }),
).pipe(
  Command.withDescription("Manage the offline recovery recipient"),
  Command.withSubcommands([recoveryRotateCommand]),
);
