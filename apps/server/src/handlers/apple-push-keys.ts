import { fromBase64, toBase64 } from "@better-update/encoding";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { assertVaultVersionCurrent } from "../application/assert-vault-version";
import { assertBindableProject, autoBindCredential } from "../application/auto-bind-credential";
import { deleteCredential, storeCredentialRow } from "../application/credential-objects";
import { logAudit, logSecretAccess } from "../audit/logger";
import {
  assertAppleCredentialAccess,
  assertAppleCredentialCreate,
  filterByAppleTeamRead,
} from "../auth/apple-team-access";
import { CurrentActor } from "../auth/current-actor";
import { assertOrgOwnership } from "../auth/ownership";
import { assertAccessAny, assertOrgAdmin } from "../auth/policy";
import { CredentialArtifacts } from "../cloudflare/credential-artifacts";
import { BadRequest } from "../errors";
import { toApiApplePushKey } from "../http/to-api";
import {
  toApiBadRequestReadEffect,
  toApiCrudEffect,
  toApiWriteEffect,
} from "../http/to-api-effect";
import { toDbNull } from "../lib/nullable";
import { ApplePushKeyRepo } from "../repositories/apple-push-keys";
import { AppleTeamRepo } from "../repositories/apple-teams";

const decodeBase64 = (value: string) =>
  Effect.try({
    try: () => fromBase64(value),
    catch: () => new BadRequest({ message: "Push key must be valid base64" }),
  });

// Toggle the per-row protected flag (GITLAB-RBAC-SPEC §3b) — org admin only,
// idempotent, audit-logged. The row flag is the whole gate for this
// credential; the team flag only guards team-level interactions.
const setProtectionEffect = (id: string, isProtected: boolean) =>
  toApiCrudEffect(
    Effect.gen(function* () {
      const repo = yield* ApplePushKeyRepo;
      const existing = yield* repo.findById({ id });
      yield* assertOrgOwnership(existing.organizationId, "Push key");
      yield* assertOrgAdmin;
      const ctx = yield* CurrentActor;
      yield* repo.setProtection({
        id,
        organizationId: ctx.organizationId,
        isProtected,
        now: new Date().toISOString(),
      });
      yield* logAudit({
        action: isProtected ? "apple.push-key.protect" : "apple.push-key.unprotect",
        resourceType: "appleCredential",
        resourceId: id,
        metadata: { keyId: existing.keyId },
      });
      return toApiApplePushKey({ ...existing, isProtected });
    }),
  );

export const ApplePushKeysGroupLive = HttpApiBuilder.group(
  ManagementApi,
  "applePushKeys",
  (handlers) =>
    handlers
      .handle("list", () =>
        toApiCrudEffect(
          Effect.gen(function* () {
            yield* assertAccessAny("appleCredential", "read");
            const ctx = yield* CurrentActor;
            const repo = yield* ApplePushKeyRepo;
            const items = yield* repo.listByOrg({ organizationId: ctx.organizationId });
            const visible = yield* filterByAppleTeamRead(
              items,
              (item) => item.appleTeamId,
              (item) => item.isProtected,
            );
            return { items: visible.map(toApiApplePushKey) };
          }),
        ),
      )
      .handle("upload", ({ payload }) =>
        toApiWriteEffect(
          Effect.gen(function* () {
            yield* assertAppleCredentialCreate({
              appleTeamIdentifier: payload.appleTeamIdentifier,
              projectId: payload.projectId,
            });
            yield* assertBindableProject(payload.projectId);
            const ctx = yield* CurrentActor;
            const artifacts = yield* CredentialArtifacts;
            const teams = yield* AppleTeamRepo;
            const repo = yield* ApplePushKeyRepo;

            yield* assertVaultVersionCurrent({
              organizationId: ctx.organizationId,
              vaultVersion: payload.vaultVersion,
            });

            const blob = yield* decodeBase64(payload.ciphertext);

            const team = yield* teams.upsertByAppleTeamId({
              organizationId: ctx.organizationId,
              appleTeamId: payload.appleTeamIdentifier,
              appleTeamType: payload.appleTeamType,
              name: toDbNull(payload.appleTeamName),
            });

            yield* autoBindCredential({
              resourceType: "appleTeam",
              resourceId: team.id,
              projectId: payload.projectId,
            });

            const r2Key = `apple-push-keys/${ctx.organizationId}/${crypto.randomUUID()}.p8.enc`;
            yield* artifacts.put(r2Key, blob);

            const now = new Date().toISOString();
            yield* storeCredentialRow({
              r2Key,
              write: repo.insert({
                id: payload.id,
                organizationId: ctx.organizationId,
                appleTeamId: team.id,
                keyId: payload.keyId,
                r2Key,
                wrappedDek: payload.wrappedDek,
                vaultVersion: payload.vaultVersion,
                isProtected: team.isProtected,
                createdAt: now,
                updatedAt: now,
              }),
              findStored: repo.findById({ id: payload.id }),
            });

            yield* logAudit({
              action: "apple.push-key.upload",
              resourceType: "appleCredential",
              resourceId: payload.id,
              metadata: { keyId: payload.keyId, appleTeamId: payload.appleTeamIdentifier },
            });

            return toApiApplePushKey({
              id: payload.id,
              organizationId: ctx.organizationId,
              appleTeamId: team.id,
              keyId: payload.keyId,
              r2Key,
              wrappedDek: payload.wrappedDek,
              vaultVersion: payload.vaultVersion,
              isProtected: team.isProtected,
              createdAt: now,
              updatedAt: now,
            });
          }),
        ),
      )
      .handle("delete", ({ params }) =>
        toApiCrudEffect(
          Effect.gen(function* () {
            const repo = yield* ApplePushKeyRepo;
            const existing = yield* repo.findById({ id: params.id });
            yield* assertOrgOwnership(existing.organizationId, "Push key");
            yield* assertAppleCredentialAccess({
              action: "delete",
              appleTeamRowId: existing.appleTeamId,
              credentialIsProtected: existing.isProtected,
            });
            yield* deleteCredential({
              r2Key: existing.r2Key,
              deleteRow: repo.delete({ id: params.id }),
            });
            yield* logAudit({
              action: "apple.push-key.delete",
              resourceType: "appleCredential",
              resourceId: params.id,
              metadata: { keyId: existing.keyId },
            });
            return { deleted: 1 };
          }),
        ),
      )
      .handle("download", ({ params }) =>
        toApiBadRequestReadEffect(
          Effect.gen(function* () {
            const repo = yield* ApplePushKeyRepo;
            const teams = yield* AppleTeamRepo;
            const artifacts = yield* CredentialArtifacts;

            const existing = yield* repo.findById({ id: params.id });
            yield* assertOrgOwnership(existing.organizationId, "Push key");
            const team = yield* teams.findById({ id: existing.appleTeamId });
            yield* assertAppleCredentialAccess({
              action: "download",
              appleTeamRowId: existing.appleTeamId,
              credentialIsProtected: existing.isProtected,
            });

            const blob = yield* artifacts.get(existing.r2Key, "Push key");

            yield* logSecretAccess({
              action: "apple.push-key.download",
              resourceType: "appleCredential",
              resourceId: params.id,
              metadata: { keyId: existing.keyId },
            });

            return {
              id: existing.id,
              ciphertext: toBase64(blob),
              wrappedDek: existing.wrappedDek,
              vaultVersion: existing.vaultVersion,
              keyId: existing.keyId,
              appleTeamIdentifier: team.appleTeamId,
            };
          }),
        ),
      )
      .handle("protect", ({ params }) => setProtectionEffect(params.id, true))
      .handle("unprotect", ({ params }) => setProtectionEffect(params.id, false)),
);
