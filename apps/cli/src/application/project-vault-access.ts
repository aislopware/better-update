import { Effect, Result } from "effect";

import { attemptStep } from "./attempt-step";
import { heldVaults } from "./vault-exclusion";
import { currentVaultHolders } from "./vault-rotation";

import type { ApiClient } from "../services/api-client";
import type { HeldVaults } from "./vault-exclusion";

const NO_VAULTS: HeldVaults = { credentials: false, env: false };

/**
 * Which vaults the robots of a project can open. A failed read comes back as a
 * value: it must not stop the deletion of the project.
 */
export const readProjectVaultAccess = (api: ApiClient, projectId: string) =>
  attemptStep(
    Effect.gen(function* () {
      const { items } = yield* api["robot-accounts"].list({ query: { projectId } });
      const keyIds = items.flatMap((robot) => robot.userEncryptionKeyId ?? []);
      if (keyIds.length === 0) {
        return NO_VAULTS;
      }
      const holders = yield* currentVaultHolders(api).pipe(
        // An org without a vault: there is nothing to rotate.
        Effect.catchTag("NotFound", () => Effect.succeed({ credentials: [], env: [] })),
      );
      const held = keyIds.map((keyId) => heldVaults(holders, keyId));
      return {
        credentials: held.some((vaults) => vaults.credentials),
        env: held.some((vaults) => vaults.env),
      } satisfies HeldVaults;
    }),
  );

type ProjectVaultAccess = Effect.Success<ReturnType<typeof readProjectVaultAccess>>;

/** The sentence a delete confirmation adds, or nothing when no vault is affected. */
export const vaultAccessWarning = (access: ProjectVaultAccess): string => {
  const consequence =
    "credential downloads stop for the whole organization until an admin rotates it.";
  if (Result.isFailure(access)) {
    return ` If a CI robot of the project can open the organization's vault, ${consequence}`;
  }
  return access.success.credentials || access.success.env
    ? ` A CI robot of the project can open the organization's vault, so ${consequence}`
    : "";
};

/**
 * The commands that let credential downloads continue after the project is gone.
 * The server says which vault waits; what the robots held answers when it cannot.
 */
export const remainingRotations = (api: ApiClient, access: ProjectVaultAccess) => {
  const held = Result.getOrElse(access, (): HeldVaults => ({ credentials: true, env: true }));
  if (!held.credentials && !held.env) {
    return Effect.succeed<readonly string[]>([]);
  }
  return api.orgVault.get().pipe(
    Effect.map((vault): HeldVaults => ({
      credentials: vault.rotationPending,
      env: vault.envRotationPending,
    })),
    Effect.catchTag("NotFound", () => Effect.succeed(NO_VAULTS)),
    Effect.orElseSucceed(() => held),
    Effect.map((pending): readonly string[] =>
      [
        pending.credentials ? "better-update credentials access rotate" : undefined,
        pending.env ? "better-update credentials env-vault rotate" : undefined,
      ].filter((command) => command !== undefined),
    ),
  );
};
