import { compact } from "@better-update/type-guards";
import { Effect, Predicate, Result } from "effect";

import { attemptStep } from "../../application/attempt-step";
import { excludeFromVaults, heldVaults, survivingHolders } from "../../application/vault-exclusion";
import { currentVaultHolders } from "../../application/vault-rotation";
import { PartialCompletionError } from "../../lib/exit-codes";
import { formatCause } from "../../lib/format-error";
import { InteractiveMode } from "../../lib/interactive-mode";
import { printHuman } from "../../lib/output";
import { promptConfirm } from "../../lib/prompts";
import { printWarn } from "../../lib/warning-style";
import { confirmRecipients } from "./vault-session";

import type { HeldVaults, VaultExclusion } from "../../application/vault-exclusion";
import type { VaultKeyHolders } from "../../application/vault-rotation";
import type { ApiClient } from "../../services/api-client";

interface RobotVaultAccess {
  readonly keyId: string;
  /** A failed read is kept as a value: it must not stop the revocation. */
  readonly holders: Result.Result<VaultKeyHolders, unknown>;
  /** Revoking a robot takes a project maintainer, rotating a vault takes an org admin. */
  readonly mayRotate: boolean;
}

const REVOKE_FIRST_NOTE =
  "Start with the first command. If it answers that the key is not a current vault recipient, the server has already removed it, and the other commands finish the job.";

/** Has the same admin gate as a rotation. When it cannot be read, the server decides. */
const readMayRotate = (api: ApiClient) =>
  attemptStep(api.me.get().pipe(Effect.map((me) => me.canViewVaultAccess))).pipe(
    Effect.map(Result.getOrElse(() => true)),
  );

/**
 * Who holds the vaults while the robot still exists, `undefined` when its key is in
 * neither.
 */
export const readRobotVaultAccess = (api: ApiClient, keyId: string | null) =>
  Effect.gen(function* () {
    if (keyId === null) {
      return undefined;
    }
    const holders = yield* attemptStep(
      currentVaultHolders(api).pipe(
        // An org without a vault: there is nothing to rotate.
        Effect.catchTag("NotFound", () => Effect.succeed({ credentials: [], env: [] })),
      ),
    );
    if (Result.isSuccess(holders)) {
      const held = heldVaults(holders.success, keyId);
      if (!held.credentials && !held.env) {
        return undefined;
      }
    }
    return { keyId, holders, mayRotate: yield* readMayRotate(api) } satisfies RobotVaultAccess;
  });

/**
 * Say what the revocation stops for everyone else, and ask whether to go on. A run
 * without prompts is not asked: it must still be able to kill a leaked bearer.
 */
export const confirmRevocation = (
  access: RobotVaultAccess,
  robot: { readonly id: string; readonly name: string },
) =>
  Effect.gen(function* () {
    yield* printWarn(
      [
        Result.isSuccess(access.holders)
          ? "This robot's key can open the organization's vault."
          : "This robot's key may be able to open the organization's vault (could not check).",
        "Once the robot is revoked, credential downloads and env reads stop for the whole organization until an org admin rotates the vault.",
        ...(access.mayRotate ? ["This command rotates it next."] : []),
      ].join(" "),
    );
    const { allow } = yield* InteractiveMode;
    return allow
      ? yield* promptConfirm(`Revoke robot account ${robot.name} (${robot.id}) now?`, {
          initialValue: false,
        })
      : true;
  });

/** The commands that finish what this run could not. */
const remainingCommands = (api: ApiClient, keyId: string, remaining: HeldVaults) =>
  attemptStep(currentVaultHolders(api)).pipe(
    Effect.map((holders) => {
      const revoke = `better-update credentials access revoke ${keyId}`;
      const rotations = [
        ...(remaining.credentials ? ["better-update credentials access rotate"] : []),
        ...(remaining.env ? ["better-update credentials env-vault rotate"] : []),
      ];
      // A server that keeps the wraps of a deleted robot would have a plain rotation
      // wrap the new key to it again, so that one is safe only once the key is gone.
      if (Result.isFailure(holders)) {
        return { commands: [revoke, ...rotations], note: REVOKE_FIRST_NOTE };
      }
      const held = heldVaults(holders.success, keyId);
      return { commands: held.credentials || held.env ? [revoke] : rotations, note: undefined };
    }),
  );

/** Ask for the confirmation, then rotate; every failure is part of the answer. */
const rotateWithoutRobot = (api: ApiClient, access: RobotVaultAccess, yes: boolean) =>
  attemptStep(
    Effect.gen(function* () {
      const { keyId } = access;
      const holders = yield* Effect.fromResult(access.holders);
      yield* printHuman("Its key could open a vault, so that vault is now rotated without it.");
      yield* confirmRecipients(survivingHolders(holders, keyId), yes);
      return yield* excludeFromVaults({ api, holders, keyId });
    }),
  ).pipe(Effect.map(Result.getOrElse((failure): VaultExclusion => ({ failure }))));

/**
 * Rotate the vaults the revoked robot's key could open. The bearer is dead by now,
 * so a failure (a declined confirmation, a locked vault) is reported as what is left
 * to do rather than as a failed revocation. A caller who may not rotate has done all
 * they can: the rotation is left to an admin, and the command succeeds.
 */
export const endRobotVaultAccess = (args: {
  readonly api: ApiClient;
  readonly robotId: string;
  readonly access: RobotVaultAccess | undefined;
  readonly yes: boolean;
}) =>
  Effect.gen(function* () {
    const { api, robotId, access } = args;
    if (access === undefined) {
      return { vaultRevoked: false, envRevoked: false, rotationPending: false };
    }
    const { keyId, mayRotate } = access;
    const { vaultVersion, envVaultVersion, failure }: VaultExclusion = mayRotate
      ? yield* rotateWithoutRobot(api, access, args.yes)
      : {};
    if (vaultVersion !== undefined) {
      yield* printHuman(
        `Revoked vault access and rotated the vault to version ${String(vaultVersion)}.`,
      );
    }
    if (envVaultVersion !== undefined) {
      yield* printHuman(
        `Revoked env-vault access and rotated the env vault to version ${String(envVaultVersion)}.`,
      );
    }
    const rotated = {
      vaultRevoked: vaultVersion !== undefined,
      envRevoked: envVaultVersion !== undefined,
    };
    if (mayRotate && failure === undefined) {
      return { ...rotated, rotationPending: false };
    }
    // Vaults that could not be read count as held.
    const held = Result.match(access.holders, {
      onSuccess: (holders) => heldVaults(holders, keyId),
      onFailure: (): HeldVaults => ({ credentials: true, env: true }),
    });
    const { commands, note } = yield* remainingCommands(api, keyId, {
      credentials: held.credentials && !rotated.vaultRevoked,
      env: held.env && !rotated.envRevoked,
    });
    const result = { ...rotated, rotationPending: true, commands, ...compact({ note }) };
    const detail = [
      `The robot is revoked and its bearer is dead, but a vault its key ${keyId} could open is not rotated yet.`,
      "Reads of that vault can stay blocked until an org admin runs, on a device with vault access:",
      ...commands.map((command) => `  ${command}`),
      ...(note === undefined ? [] : [note]),
    ].join("\n");
    if (!mayRotate || Predicate.isTagged(failure, "Forbidden")) {
      yield* printWarn(`Only an org admin can rotate a vault. ${detail}`);
      return result;
    }
    return yield* new PartialCompletionError({
      message: `${formatCause(failure)}\n${detail}`,
      failure,
      data: { revoked: true, id: robotId, ...result, userEncryptionKeyId: keyId },
      detail,
    });
  });
