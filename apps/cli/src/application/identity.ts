import {
  deriveRecipient,
  fingerprint,
  generateIdentity,
  sealIdentity,
} from "@better-update/credentials-crypto";
import { Effect } from "effect";

import type { Identity, IdentityFile } from "@better-update/credentials-crypto";

import { IdentityError } from "../lib/exit-codes";
import { parseRobotEnv } from "../lib/robot-env";
import { CliRuntime } from "../services/cli-runtime";
import { IdentityStore } from "../services/identity-store";

import type { ApiClient } from "../services/api-client";

/** The recipient the CLI would encrypt to right now, and where it came from. */
export interface ActiveRecipient {
  readonly publicKey: string;
  readonly fingerprint: string;
  readonly source: "env" | "file";
}

/**
 * Fail if this machine already has an identity — replacing a key orphans every
 * credential wrapped to it until an admin re-grants access, so that is a
 * deliberate, separate action, not a silent overwrite.
 */
export const requireNoLocalIdentity: Effect.Effect<void, IdentityError, IdentityStore> = Effect.gen(
  function* () {
    const store = yield* IdentityStore;
    if ((yield* store.load) !== null) {
      return yield* new IdentityError({
        message:
          "An identity already exists at ~/.better-update/identity.json. If it was never registered with this organization, run `better-update credentials identity register`. To create a new device key instead, remove the file first (you will lose access to credentials wrapped to the old key until an admin re-grants it).",
      });
    }
    return undefined;
  },
);

/** Generate, seal, and persist a fresh device identity. */
export const createLocalIdentity = (
  passphrase: string,
): Effect.Effect<Identity, IdentityError, IdentityStore> =>
  Effect.gen(function* () {
    yield* requireNoLocalIdentity;
    const store = yield* IdentityStore;
    const identity = yield* Effect.promise(async () => generateIdentity());
    const file = yield* Effect.promise(async () =>
      sealIdentity({ privateKey: identity.privateKey, passphrase }),
    );
    yield* store.save(file);
    return identity;
  });

/** Load the on-disk identity envelope, failing with guidance if none is set up. */
export const loadIdentityFileOrFail: Effect.Effect<IdentityFile, IdentityError, IdentityStore> =
  Effect.gen(function* () {
    const store = yield* IdentityStore;
    const file = yield* store.load;
    if (file === null) {
      return yield* new IdentityError({
        message: "No identity found. Run `better-update credentials identity create` first.",
      });
    }
    return file;
  });

/**
 * The recipient kind implied by where the identity came from. An identity loaded
 * from the env (`BETTER_UPDATE_ROBOT` or the deprecated `BETTER_UPDATE_IDENTITY`)
 * is a CI **machine** recipient — org-owned, with no user session; an on-disk
 * identity is a user-owned **device**. Picking the wrong kind is rejected by the
 * server (a device key requires a user session, which a token-authenticated CI
 * run does not have).
 */
export const recipientKind = (source: ActiveRecipient["source"]): "device" | "machine" =>
  source === "env" ? "machine" : "device";

/**
 * Register a public device recipient on the server (self-service — the caller's
 * own key). Robot (machine) recipients are no longer registered through this
 * generic endpoint; they are created internally, alongside a bearer secret, by
 * `credentials robot create` (see application/robot.ts).
 */
export const registerRecipient = (
  api: ApiClient,
  args: {
    readonly kind: "device";
    readonly publicKey: string;
    readonly fingerprint: string;
    readonly label: string;
  },
) =>
  api.userEncryptionKeys.register({
    payload: {
      kind: args.kind,
      publicKey: args.publicKey,
      label: args.label,
      fingerprint: args.fingerprint,
    },
  });

/**
 * The private key of the identity the CLI would act as right now, preferring a
 * `BETTER_UPDATE_ROBOT` credential (bundled bearer + vault identity) over the
 * older standalone `BETTER_UPDATE_IDENTITY` (deprecated, vault-decrypt-only —
 * kept as a fallback for orgs that minted a robot before this env var existed),
 * over the on-disk device identity. `undefined` when only a bearer half is
 * present (a `BETTER_UPDATE_ROBOT` with no linked vault identity yet).
 */
export const activeEnvPrivateKey: Effect.Effect<string | undefined, IdentityError, CliRuntime> =
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    const robotEnv = yield* runtime.getEnv("BETTER_UPDATE_ROBOT");
    if (robotEnv) {
      const parsed = yield* parseRobotEnv(robotEnv);
      if (parsed.identity) {
        return parsed.identity;
      }
    }
    return yield* runtime.getEnv("BETTER_UPDATE_IDENTITY");
  });

/**
 * The recipient the CLI would encrypt to right now: an env-sourced robot
 * identity (CI) takes precedence over the on-disk device identity. Neither path
 * needs a passphrase — only the public half is resolved.
 */
export const activeRecipient: Effect.Effect<
  ActiveRecipient,
  IdentityError,
  CliRuntime | IdentityStore
> = Effect.gen(function* () {
  const envKey = yield* activeEnvPrivateKey;
  if (envKey !== undefined && envKey.length > 0) {
    const publicKey = yield* Effect.tryPromise({
      try: async () => deriveRecipient(envKey),
      catch: () =>
        new IdentityError({ message: "The robot's private key is not a valid age identity key." }),
    });
    return { publicKey, fingerprint: fingerprint(publicKey), source: "env" as const };
  }
  const file = yield* loadIdentityFileOrFail;
  return { publicKey: file.publicKey, fingerprint: file.fingerprint, source: "file" as const };
});
