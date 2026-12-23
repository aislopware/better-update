import { Effect } from "effect";

import type { UserEncryptionKey } from "@better-update/api";

import { getActiveOrgId } from "../../application/credential-cipher";
import { unlockVaultKeyInteractive } from "../../application/vault-access";
import { IdentityError } from "../../lib/exit-codes";
import { printHuman, printHumanKeyValue } from "../../lib/output";
import { OutputMode } from "../../lib/output-mode";
import { promptConfirm, promptText } from "../../lib/prompts";

import type { ApiClient } from "../../services/api-client";

/**
 * Unlock the vault key for an interactive command: reuse the OS-keychain-cached
 * key when live, prompt for the device passphrase only on a cache miss, and none
 * at all for a CI robot's env-sourced key (`BETTER_UPDATE_ROBOT` or the
 * deprecated `BETTER_UPDATE_IDENTITY`).
 *
 * Resolves the active org itself — the cache is keyed by it, and the admin
 * commands that call this (device/access/robot) already do enough round-trips
 * that one more `/api/me` is free. Flows that have the org in hand call
 * `unlockVaultKeyInteractive` directly instead.
 */
export const unlockVaultInteractively = (api: ApiClient) =>
  Effect.gen(function* () {
    const orgId = yield* getActiveOrgId(api);
    return yield* unlockVaultKeyInteractive(api, { orgId });
  });

/** Resolve a recipient selector (key id or fingerprint) from a flag, prompting if absent. */
export const resolveSelector = (flag: string | undefined, message: string) =>
  Effect.gen(function* () {
    if (flag && flag.trim().length > 0) {
      return flag.trim();
    }
    return yield* promptText(message);
  });

/** Longest recipient printed whole: an X25519 one has 62 characters. */
const MAX_DISPLAY_RECIPIENT = 80;

/**
 * An age recipient as shown to the user: whole in JSON mode, shortened for humans. A
 * post-quantum recipient has about 1,960 characters; the fingerprint is what users
 * verify.
 */
export const displayRecipient = (recipient: string) =>
  Effect.gen(function* () {
    const mode = yield* OutputMode;
    return mode.json || recipient.length <= MAX_DISPLAY_RECIPIENT
      ? recipient
      : `${recipient.slice(0, 24)}…${recipient.slice(-12)}`;
  });

/** Print a recipient's identifying details for out-of-band fingerprint verification. */
export const printRecipientDetails = (target: UserEncryptionKey) =>
  Effect.gen(function* () {
    yield* printHumanKeyValue([
      ["Label", target.label],
      ["Kind", target.kind],
      ["Recipient (public key)", yield* displayRecipient(target.publicKey)],
      ["Fingerprint", target.fingerprint],
    ]);
  });

/**
 * Show a target recipient's fingerprint and require explicit out-of-band
 * confirmation before wrapping the vault key to it — the trust-on-first-use
 * verification that stops a swapped public key from silently gaining access.
 * `--yes` skips it for scripted grants that already pass the exact fingerprint.
 */
export const confirmFingerprint = (target: UserEncryptionKey, skip: boolean) =>
  Effect.gen(function* () {
    yield* printRecipientDetails(target);
    if (skip) {
      return undefined;
    }
    const verified = yield* promptConfirm(
      "Have you verified this fingerprint out-of-band with the recipient?",
      { initialValue: false },
    );
    if (!verified) {
      return yield* new IdentityError({
        message: "Cancelled — verify the recipient fingerprint out-of-band first.",
      });
    }
    return undefined;
  });

/**
 * List the keys a rotated vault stays open to and require out-of-band confirmation.
 * One confirmation covers the whole list: a prompt per recipient made revoking from
 * a large org a slog.
 */
export const confirmRecipients = (recipients: readonly UserEncryptionKey[], skip: boolean) =>
  Effect.gen(function* () {
    yield* printHuman("The rotated vault key will be re-wrapped to these recipients:");
    yield* Effect.forEach(recipients, printRecipientDetails, { discard: true });
    if (skip) {
      return undefined;
    }
    const verified = yield* promptConfirm(
      "Have you verified these recipient fingerprints out-of-band?",
      { initialValue: false },
    );
    if (!verified) {
      return yield* new IdentityError({
        message: "Cancelled — verify the recipient fingerprints out-of-band first.",
      });
    }
    return undefined;
  });
