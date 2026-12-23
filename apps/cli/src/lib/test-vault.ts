import {
  generateIdentity,
  generateVaultKey,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { toBase64 } from "@better-update/encoding";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";

import { sealForUpload } from "../application/credential-cipher";
import { ApiClientService } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { makeInteractiveModeLayer } from "./interactive-mode";
import { makeOutputModeLayer } from "./output-mode";

import type { VaultSession } from "../application/credential-cipher";
import type { ApiClient } from "../services/api-client";

const ORG_ID = "org-1";

/**
 * An org vault with one recipient: seals real envelopes and answers the requests that
 * unlock it, so a command under test decrypts them the way it does in production.
 */
export const makeTestVault = Effect.gen(function* () {
  const identity = yield* Effect.promise(async () => generateIdentity());
  const vaultKey = generateVaultKey();
  const wrapped = yield* Effect.promise(async () =>
    wrapVaultKey({ vaultKey, recipient: identity.publicKey }),
  );
  const session: VaultSession = {
    orgId: ORG_ID,
    vault: { vaultKey, vaultVersion: 1, keyId: "key-1" },
    vaultKind: "credentials",
  };
  return {
    privateKey: identity.privateKey,
    /** The `{ id, ciphertext, … }` envelope of a stored credential. */
    seal: (credentialType: string, secret: Record<string, unknown>) =>
      sealForUpload({ session, credentialType, metadata: {}, secret }),
    api: {
      me: { get: () => Effect.succeed({ activeOrganization: { id: ORG_ID } }) },
      userEncryptionKeys: {
        list: () => Effect.succeed({ items: [{ id: "key-1", publicKey: identity.publicKey }] }),
      },
      orgVault: {
        get: () => Effect.succeed({ vaultVersion: 1, rotationPending: false }),
        getWrap: () => Effect.succeed({ vaultVersion: 1, wrappedKey: toBase64(wrapped) }),
      },
    },
  };
});

/** The services of a command run in `projectRoot` without prompts, as the vault's recipient. */
export const testCommandServices = (params: {
  readonly projectRoot: string;
  readonly api: ApiClient;
  readonly privateKey: string;
}) =>
  Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(ApiClientService, {
      get: Effect.succeed(params.api),
      exchangeOneTimeToken: () => Effect.die("not used"),
      listOrganizations: Effect.die("not used"),
      setActiveOrganization: () => Effect.die("not used"),
    }),
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: process.platform,
      cwd: Effect.succeed(params.projectRoot),
      homeDirectory: Effect.succeed(params.projectRoot),
      userName: Effect.succeed("example"),
      getEnv: (name: string) =>
        Effect.succeed(name === "BETTER_UPDATE_IDENTITY" ? params.privateKey : undefined),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: () => Effect.void,
    }),
    Layer.succeed(IdentityStore, {
      load: Effect.sync(() => null),
      save: () => Effect.void,
      clear: Effect.void,
    }),
    DeviceUnlockMemoLive,
    makeInteractiveModeLayer(false),
    makeOutputModeLayer(false),
  );
