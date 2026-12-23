import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import type { AddVaultWrapBody } from "@better-update/api";

import { ManagementApi } from "../api";
import { assertEnvWrapSet } from "../application/assert-env-wrap-set";
import { assertVaultRecipientOwnerInOrg } from "../application/assert-vault-recipient-in-org";
import {
  assertRecipientsEligible,
  assertRotationRecipients,
  isForeignOrgKey,
} from "../application/assert-vault-recipients";
import { logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";
import { assertPermission, assertVaultParticipant } from "../auth/permissions";
import { BadRequest, Conflict, NotFound } from "../errors";
import { toApiCrudEffect, toApiWriteEffect } from "../http/to-api-effect";
import { toApiOrgVault, toApiOrgVaultKeyWrap } from "../http/to-api-vault";
import { OrgVaultRepo } from "../repositories/org-vault";
import { UserEncryptionKeyRepo } from "../repositories/user-encryption-keys";
import { isEnvVaultForked } from "../vault-models";
import { reconcileVaultAccess } from "./reconcile-vault-access";

import type { CredentialRef } from "../vault-models";

/**
 * Coverage rule: a rotation must re-wrap EVERY credential at the current version.
 * A partial rotation would leave some credential decryptable by the old key, so
 * it is refused outright. An upload that lands after this read is caught by
 * `repo.rotate`, whose batch aborts when it leaves a credential behind.
 */
const assertCoversAllCredentials = (
  refs: readonly CredentialRef[],
  credentialDeks: readonly { readonly credentialType: string; readonly credentialId: string }[],
): Effect.Effect<void, BadRequest> =>
  Effect.gen(function* () {
    const submitted = new Set(
      credentialDeks.map((dek) => `${dek.credentialType}:${dek.credentialId}`),
    );
    if (submitted.size !== credentialDeks.length) {
      return yield* new BadRequest({ message: "Duplicate credential in rotation DEK updates" });
    }
    const expected = new Set(refs.map((ref) => `${ref.credentialType}:${ref.id}`));
    const coversAll =
      expected.size === submitted.size && [...expected].every((key) => submitted.has(key));
    if (!coversAll) {
      return yield* new BadRequest({
        message: `Rotation must re-wrap every credential at the current version (${expected.size}); partial rotation refused`,
      });
    }
  });

// Wrap the vault key to a recipient. Extracted from the group so its (handlers)
// callback stays within the max-lines budget.
const handleAddWrap = ({ payload }: { readonly payload: typeof AddVaultWrapBody.Type }) =>
  toApiWriteEffect(
    Effect.gen(function* () {
      // Any vault participant may reach this before we touch a key, so a
      // caller without vault participation can't probe key existence.
      yield* assertVaultParticipant;
      const ctx = yield* CurrentActor;
      const repo = yield* OrgVaultRepo;
      const keyRepo = yield* UserEncryptionKeyRepo;

      const key = yield* keyRepo.findById({ id: payload.wrap.userEncryptionKeyId });
      if (isForeignOrgKey(key, ctx.organizationId)) {
        return yield* new NotFound({ message: "Encryption key not found" });
      }

      // Revocation is one-way: a revoked key may never re-enter the recipient set
      // (admin grant or self-link). See vault-lifecycle-revocation §3.
      if (key.revokedAt !== null) {
        return yield* new BadRequest({ message: "Cannot wrap the vault to a revoked key" });
      }

      // Self-link (adding your OWN new device) is self-service for any member;
      // wrapping to anyone/anything else is a grant gated to admin/owner.
      const isSelfLink = key.kind === "device" && ctx.userId !== null && key.userId === ctx.userId;
      if (!isSelfLink) {
        yield* assertPermission("vaultAccess", "create");
        // Device keys carry no organization_id, so confirm the owner is a member.
        if (key.kind === "device") {
          yield* assertVaultRecipientOwnerInOrg({
            ownerUserId: key.userId,
            organizationId: ctx.organizationId,
          });
        }
      }

      // Reject early if the vault doesn't exist; `addWrap` itself CAS-guards the version.
      const vault = yield* repo.getVault({ organizationId: ctx.organizationId });
      if (vault === null) {
        return yield* new NotFound({ message: "Vault not initialized" });
      }

      const now = new Date().toISOString();
      const wrap = yield* repo.addWrap({
        organizationId: ctx.organizationId,
        vaultVersion: payload.vaultVersion,
        userEncryptionKeyId: payload.wrap.userEncryptionKeyId,
        wrappedKey: payload.wrap.wrappedKey,
        now,
      });

      yield* logAudit({
        action: "vault.wrap.add",
        resourceType: "vaultAccess",
        resourceId: payload.wrap.userEncryptionKeyId,
        metadata: { kind: key.kind, selfLink: isSelfLink, vaultVersion: payload.vaultVersion },
      });

      // The insert checks the membership but not the roles: the owner of the key can
      // have lost theirs since the checks above, with a reconcile that ran too early.
      if (key.kind === "device") {
        yield* reconcileVaultAccess({
          organizationId: ctx.organizationId,
          reason: `vault-grant:${key.id}`,
        });
      }

      return toApiOrgVaultKeyWrap(wrap);
    }),
  );

export const OrgVaultGroupLive = HttpApiBuilder.group(ManagementApi, "orgVault", (handlers) =>
  handlers
    .handle("get", () =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertVaultParticipant;
          const ctx = yield* CurrentActor;
          const repo = yield* OrgVaultRepo;
          const vault = yield* repo.getVault({ organizationId: ctx.organizationId });
          if (vault === null) {
            return yield* new NotFound({ message: "Vault not initialized" });
          }
          return toApiOrgVault(vault);
        }),
      ),
    )
    .handle("bootstrap", ({ payload }) =>
      toApiWriteEffect(
        Effect.gen(function* () {
          yield* assertPermission("vaultAccess", "create");
          const ctx = yield* CurrentActor;
          const repo = yield* OrgVaultRepo;

          const ids = payload.wraps.map((wrap) => wrap.userEncryptionKeyId);
          if (new Set(ids).size !== ids.length) {
            return yield* new BadRequest({ message: "Duplicate recipient in bootstrap wraps" });
          }

          // Born forked: env vault is set up at bootstrap. At genesis its recipients
          // are the same device + recovery keys as the credentials vault, so both sets
          // follow the same rules, and neither can hold an account key yet.
          yield* assertEnvWrapSet(payload.envWraps);
          const keys = yield* assertRecipientsEligible({
            organizationId: ctx.organizationId,
            recipients: [...ids.map((recipientId) => ({ recipientId })), ...payload.envWraps],
          });
          if (keys.some((key) => key.kind === "account")) {
            return yield* new BadRequest({
              message: "Bootstrap wraps cannot target an account key (none exist at genesis)",
            });
          }

          // Break-glass invariant: a vault with no offline recovery recipient can
          // be permanently lost if every device is lost, so require one up front.
          if (!keys.some((key) => key.kind === "recovery" && ids.includes(key.id))) {
            return yield* new BadRequest({
              message: "Bootstrap must include an offline recovery recipient",
            });
          }

          const now = new Date().toISOString();
          const vault = yield* repo.bootstrap({
            organizationId: ctx.organizationId,
            wraps: payload.wraps,
            envWraps: payload.envWraps,
            now,
          });

          yield* logAudit({
            action: "vault.bootstrap",
            resourceType: "vaultAccess",
            resourceId: ctx.organizationId,
            metadata: {
              recipientCount: payload.wraps.length,
              envRecipientCount: payload.envWraps.length,
            },
          });

          return toApiOrgVault(vault);
        }),
      ),
    )
    .handle("listWraps", () =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertVaultParticipant;
          const ctx = yield* CurrentActor;
          const repo = yield* OrgVaultRepo;
          const vault = yield* repo.getVault({ organizationId: ctx.organizationId });
          if (vault === null) {
            return yield* new NotFound({ message: "Vault not initialized" });
          }
          const wraps = yield* repo.listWraps({
            organizationId: ctx.organizationId,
            vaultVersion: vault.vaultVersion,
          });
          return {
            vaultVersion: vault.vaultVersion,
            recipients: wraps.map((wrap) => ({
              userEncryptionKeyId: wrap.userEncryptionKeyId,
              createdAt: wrap.createdAt,
            })),
          };
        }),
      ),
    )
    .handle("addWrap", handleAddWrap)
    .handle("getWrap", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertVaultParticipant;
          const ctx = yield* CurrentActor;
          const repo = yield* OrgVaultRepo;
          const keyRepo = yield* UserEncryptionKeyRepo;

          const key = yield* keyRepo.findById({ id: params.keyId });
          // Visible to the caller only if it's their own device or an org-owned key here.
          const isOwnDevice = ctx.userId !== null && key.userId === ctx.userId;
          const isOrgKey = key.organizationId === ctx.organizationId;
          if (!isOwnDevice && !isOrgKey) {
            return yield* new NotFound({ message: "Encryption key not found" });
          }

          const vault = yield* repo.getVault({ organizationId: ctx.organizationId });
          if (vault === null) {
            return yield* new NotFound({ message: "Vault not initialized" });
          }

          const wrap = yield* repo.findWrap({
            organizationId: ctx.organizationId,
            vaultVersion: vault.vaultVersion,
            userEncryptionKeyId: params.keyId,
          });
          if (wrap === null) {
            return yield* new NotFound({
              message: "No vault key wrap for this recipient — request access",
            });
          }

          // Fetching one's wrap IS using the key (the caller unwraps it to
          // unlock the vault) — stamp last-used. Telemetry only: a failed
          // stamp must never fail the unlock.
          yield* keyRepo
            .touchLastUsed({ id: params.keyId, now: new Date().toISOString() })
            .pipe(Effect.catchCause(() => Effect.void));

          return { vaultVersion: wrap.vaultVersion, wrappedKey: wrap.wrappedKey };
        }),
      ),
    )
    .handle("listCredentialDeks", () =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertVaultParticipant;
          const ctx = yield* CurrentActor;
          const repo = yield* OrgVaultRepo;
          const vault = yield* repo.getVault({ organizationId: ctx.organizationId });
          if (vault === null) {
            return yield* new NotFound({ message: "Vault not initialized" });
          }
          const deks = yield* repo.listCredentialDeks({
            organizationId: ctx.organizationId,
            // Post-cutover, env DEKs belong to the env vault and are excluded here.
            includeEnv: !isEnvVaultForked(vault),
          });
          return { vaultVersion: vault.vaultVersion, deks };
        }),
      ),
    )
    .handle("rotate", ({ payload }) =>
      toApiWriteEffect(
        Effect.gen(function* () {
          // Revoke/rotate is a destructive admin op — it invalidates the old vault key.
          yield* assertPermission("vaultAccess", "delete");
          const ctx = yield* CurrentActor;
          const repo = yield* OrgVaultRepo;

          const recipientIds = payload.recipientWraps.map((wrap) => wrap.userEncryptionKeyId);
          if (new Set(recipientIds).size !== recipientIds.length) {
            return yield* new BadRequest({ message: "Duplicate recipient in rotation wraps" });
          }

          // Cheap prechecks, for readable errors: `repo.rotate` repeats the version,
          // recipient and coverage rules atomically.
          const vault = yield* repo.getVault({ organizationId: ctx.organizationId });
          if (vault === null) {
            return yield* new NotFound({ message: "Vault not initialized" });
          }
          if (vault.vaultVersion !== payload.fromVersion) {
            return yield* new Conflict({
              message: "Vault version changed since read; re-fetch and retry",
            });
          }

          const previousWraps = yield* repo.listWraps({
            organizationId: ctx.organizationId,
            vaultVersion: payload.fromVersion,
          });
          yield* assertRotationRecipients({
            organizationId: ctx.organizationId,
            recipients: recipientIds.map((recipientId) => ({ recipientId })),
            holders: previousWraps.map((wrap) => ({ recipientId: wrap.userEncryptionKeyId })),
          });

          const refs = yield* repo.listCredentialRefs({
            organizationId: ctx.organizationId,
            includeEnv: !isEnvVaultForked(vault),
          });
          yield* assertCoversAllCredentials(refs, payload.credentialDeks);

          // The revoked recipients, for the audit trail.
          const surviving = new Set(recipientIds);
          const removedRecipients = previousWraps
            .map((wrap) => wrap.userEncryptionKeyId)
            .filter((id) => !surviving.has(id));

          const now = new Date().toISOString();
          const rotated = yield* repo.rotate({
            organizationId: ctx.organizationId,
            fromVersion: payload.fromVersion,
            recipientWraps: payload.recipientWraps,
            credentialDeks: payload.credentialDeks,
            now,
          });

          yield* logAudit({
            action: "vault.rotate",
            resourceType: "vaultAccess",
            resourceId: ctx.organizationId,
            metadata: {
              fromVersion: payload.fromVersion,
              toVersion: rotated.vaultVersion,
              recipientCount: recipientIds.length,
              removedRecipients,
              credentialCount: payload.credentialDeks.length,
            },
          });

          return toApiOrgVault(rotated);
        }),
      ),
    ),
);
