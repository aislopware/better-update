import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { Argument, Command } from "effect/cli";

import type { UserEncryptionKey } from "@better-update/api";

import { getActiveOrgId } from "../../application/credential-cipher";
import {
  grantEnvRecipientIdempotent,
  orgHasCutOver,
  toEnvRecipient,
} from "../../application/env-vault-access";
import { findRecipient, grantRecipientIdempotent } from "../../application/vault-access";
import { excludeFromVaults, heldVaults, survivingHolders } from "../../application/vault-exclusion";
import {
  currentRecipients,
  currentVaultHolders,
  rotateVaultTo,
  toRotationRecipient,
} from "../../application/vault-rotation";
import { IdentityError, PartialCompletionError } from "../../lib/exit-codes";
import { formatCause } from "../../lib/format-error";
import { printHuman, printHumanList } from "../../lib/output";
import { optionalArgument, yesFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { recoverCommand, recoveryCommand } from "./access-recovery";
import { confirmFingerprint, confirmRecipients, resolveSelector } from "./vault-session";

// Build a recipient view row. Kept at module scope — NOT inside the `.map`
// callback below — so the object spread satisfies `prefer-object-spread` without
// tripping `no-map-spread` (the two rules conflict for an inline map + spread).
const toRecipientView = (userEncryptionKeyId: string, key: UserEncryptionKey | undefined) => ({
  userEncryptionKeyId,
  ...compact({ kind: key?.kind, label: key?.label, fingerprint: key?.fingerprint }),
});

const listHandler = Effect.fn(
  function* () {
    const api = yield* apiClient;
    const [{ recipients, vaultVersion }, { items }, vault] = yield* Effect.all(
      [api.orgVault.listWraps(), api.userEncryptionKeys.list(), api.orgVault.get()],
      { concurrency: "unbounded" },
    );
    const byId = new Map(items.map((key) => [key.id, key]));
    yield* printHuman(`Vault version ${vaultVersion}`);
    if (vault.rotationPending) {
      yield* printHuman(
        `⚠ Rotation pending — a recipient was removed (${vault.rotationPendingReason ?? "vault access revoked"}). ` +
          "Credential downloads are blocked until you run `credentials access rotate`.",
      );
    }
    const rows = recipients.map((recipient) => {
      const key = byId.get(recipient.userEncryptionKeyId);
      return [
        recipient.userEncryptionKeyId,
        key?.kind ?? "?",
        key?.label ?? "(unknown)",
        key?.fingerprint ?? "-",
      ];
    });
    yield* printHumanList(
      ["Key ID", "Kind", "Label", "Fingerprint"],
      rows,
      "No recipients hold the vault key yet.",
    );
    return {
      vaultVersion,
      rotationPending: vault.rotationPending,
      recipients: recipients.map((recipient) =>
        toRecipientView(recipient.userEncryptionKeyId, byId.get(recipient.userEncryptionKeyId)),
      ),
    };
  },
  runCommand({ json: "value" }),
);

const listCommand = Command.make("list", {}, listHandler).pipe(
  Command.withDescription("List recipients that currently hold the org vault key"),
);

const grantCommand = Command.make(
  "grant",
  {
    recipient: Argument.String("recipient").pipe(
      Argument.withDescription("Key id or fingerprint of the recipient to grant"),
      optionalArgument,
    ),
    yes: yesFlag("Skip the out-of-band fingerprint confirmation prompt"),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const selector = yield* resolveSelector(args.recipient, "Recipient key id or fingerprint:");
      const target = yield* findRecipient(api, selector);
      yield* confirmFingerprint(target, args.yes);
      const orgId = yield* getActiveOrgId(api);
      const outcome = yield* grantRecipientIdempotent({ api, orgId, target });
      yield* printHuman(
        outcome === "granted"
          ? `Granted vault access to ${target.label} (${target.fingerprint}).`
          : `${target.label} (${target.fingerprint}) already has vault access.`,
      );
      // Post-cutover the env vault is a SEPARATE key, so the grant above does
      // not cover env decryption — wrap the env key to the same recipient.
      // Best-effort: the credentials grant already landed, so a failure here
      // degrades to the `access grant-env` hand-off instead of sinking the
      // command. Pre-cutover env is sealed under the credentials vault:
      // nothing extra to grant.
      const envGranted = (yield* orgHasCutOver(api))
        ? yield* grantEnvRecipientIdempotent(api, toEnvRecipient(target)).pipe(
            Effect.as(true),
            Effect.catch((error) =>
              printHuman(
                `⚠ Env vault not granted: ${formatCause(error)}\n` +
                  `  Grant it later: better-update credentials access grant-env ${target.id}`,
              ).pipe(Effect.as(false)),
            ),
          )
        : false;
      if (envGranted) {
        yield* printHuman(`✓ Granted env-vault access to ${target.label}.`);
      }
      return {
        granted: true,
        alreadyGranted: outcome === "already",
        envGranted,
        recipient: { id: target.id, fingerprint: target.fingerprint },
      };
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Grant another recipient access to the vault — credentials and, post-cutover, env (admin/owner)",
  ),
);

const grantEnvCommand = Command.make(
  "grant-env",
  {
    recipient: Argument.String("recipient").pipe(
      Argument.withDescription("Key id or fingerprint of the recipient to grant"),
      optionalArgument,
    ),
    yes: yesFlag("Skip the out-of-band fingerprint confirmation prompt"),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const selector = yield* resolveSelector(args.recipient, "Recipient key id or fingerprint:");
      const target = yield* findRecipient(api, selector);
      if (!(yield* orgHasCutOver(api))) {
        return yield* new IdentityError({
          message:
            "This organization's env values are still sealed under the credentials vault (no env cutover) — a credentials-vault grant already covers env; nothing to do.",
        });
      }
      yield* confirmFingerprint(target, args.yes);
      const outcome = yield* grantEnvRecipientIdempotent(api, toEnvRecipient(target));
      yield* printHuman(
        outcome === "granted"
          ? `✓ Granted env-vault access to ${target.label} (${target.fingerprint}).`
          : `${target.label} is already an env-vault recipient — nothing to do.`,
      );
      return {
        envGranted: true,
        alreadyGranted: outcome === "already",
        recipient: { id: target.id, fingerprint: target.fingerprint },
      };
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Grant an existing recipient access to the env vault alone — backfill for one granted before `access grant` covered both vaults (admin/owner)",
  ),
);

const rotateCommand = Command.make(
  "rotate",
  {
    yes: yesFlag("Skip the out-of-band fingerprint confirmation prompt"),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const recipients = yield* currentRecipients(api);
      yield* confirmRecipients(recipients, args.yes);
      const rotated = yield* rotateVaultTo({
        api,
        recipients: recipients.map(toRotationRecipient),
      });
      yield* printHuman(
        `Rotated the vault to version ${String(rotated.vaultVersion)} (${String(recipients.length)} recipients).`,
      );
      return { vaultVersion: rotated.vaultVersion, recipients: recipients.length };
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Rotate the vault key, re-wrapping every credential to the same recipients (admin)",
  ),
);

/** Whether revoking `target` would leave `holders` without a recovery key. */
const isLastRecovery = (holders: readonly UserEncryptionKey[], target: UserEncryptionKey) =>
  holders.some((key) => key.id === target.id) &&
  !holders.some((key) => key.kind === "recovery" && key.id !== target.id);

const revokeCommand = Command.make(
  "revoke",
  {
    recipient: Argument.String("recipient").pipe(
      Argument.withDescription("Key id or fingerprint of the recipient to revoke"),
      optionalArgument,
    ),
    yes: yesFlag("Skip the out-of-band fingerprint confirmation prompt"),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const selector = yield* resolveSelector(
        args.recipient,
        "Recipient key id or fingerprint to revoke:",
      );
      const target = yield* findRecipient(api, selector);
      const holders = yield* currentVaultHolders(api);
      const held = heldVaults(holders, target.id);
      if (!held.credentials && !held.env) {
        return yield* new IdentityError({
          message: `${target.label} (${target.fingerprint}) is not a current vault recipient.`,
        });
      }
      if (isLastRecovery(holders.credentials, target) || isLastRecovery(holders.env, target)) {
        return yield* new IdentityError({
          message:
            "Refusing to revoke the offline recovery recipient — rotate it with `credentials access recovery rotate` instead.",
        });
      }
      yield* confirmRecipients(survivingHolders(holders, target.id), args.yes);
      const exclusion = yield* excludeFromVaults({ api, holders, keyId: target.id });
      const { vaultVersion, envVaultVersion } = exclusion;
      if (vaultVersion !== undefined) {
        yield* printHuman(
          `Revoked ${target.label} and rotated the vault to version ${String(vaultVersion)}.`,
        );
      }
      if (envVaultVersion !== undefined) {
        yield* printHuman(
          `Revoked env-vault access and rotated the env vault to version ${String(envVaultVersion)}.`,
        );
      }
      const result = {
        revoked: { id: target.id, fingerprint: target.fingerprint },
        ...compact({ vaultVersion, envVaultVersion }),
        envRevoked: envVaultVersion !== undefined,
      };
      if (exclusion.failure === undefined) {
        return result;
      }
      if (vaultVersion === undefined) {
        return yield* Effect.fail(exclusion.failure);
      }
      const detail =
        `${target.label} can no longer read credentials, but it can still read env values. ` +
        `Run \`better-update credentials access revoke ${target.id}\` again to finish.`;
      return yield* new PartialCompletionError({
        message: `${formatCause(exclusion.failure)}\n${detail}`,
        failure: exclusion.failure,
        data: result,
        detail,
      });
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Revoke a recipient and rotate the key of each vault it can open, credentials and env, so it can no longer decrypt (admin)",
  ),
);

export const accessCommand = Command.make("access", {}, listHandler).pipe(
  Command.withDescription(
    "Inspect, grant, rotate, revoke, and recover access to the org credential vault",
  ),
  Command.withSubcommands([
    listCommand,
    grantCommand,
    grantEnvCommand,
    rotateCommand,
    revokeCommand,
    recoverCommand,
    recoveryCommand,
  ]),
);
