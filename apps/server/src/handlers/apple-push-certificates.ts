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
import { toApiApplePushCertificate } from "../http/to-api";
import {
  toApiBadRequestReadEffect,
  toApiCrudEffect,
  toApiWriteEffect,
} from "../http/to-api-effect";
import { toDbNull } from "../lib/nullable";
import { ApplePushCertificateRepo } from "../repositories/apple-push-certificates";
import { AppleTeamRepo } from "../repositories/apple-teams";

const decodeBase64 = (value: string) =>
  Effect.try({
    try: () => fromBase64(value),
    catch: () => new BadRequest({ message: "Push certificate must be valid base64" }),
  });

// Toggle the per-row protected flag (GITLAB-RBAC-SPEC §3b) — org admin only,
// idempotent, audit-logged. The row flag is the whole gate for this
// credential; the team flag only guards team-level interactions.
const setProtectionEffect = (id: string, isProtected: boolean) =>
  toApiCrudEffect(
    Effect.gen(function* () {
      const repo = yield* ApplePushCertificateRepo;
      const existing = yield* repo.findById({ id });
      yield* assertOrgOwnership(existing.organizationId, "Push certificate");
      yield* assertOrgAdmin;
      const ctx = yield* CurrentActor;
      yield* repo.setProtection({
        id,
        organizationId: ctx.organizationId,
        isProtected,
        now: new Date().toISOString(),
      });
      yield* logAudit({
        action: isProtected ? "apple.push-certificate.protect" : "apple.push-certificate.unprotect",
        resourceType: "appleCredential",
        resourceId: id,
        metadata: {
          serialNumber: existing.serialNumber,
          bundleIdentifier: existing.bundleIdentifier,
        },
      });
      return toApiApplePushCertificate({ ...existing, isProtected });
    }),
  );

export const ApplePushCertificatesGroupLive = HttpApiBuilder.group(
  ManagementApi,
  "applePushCertificates",
  (handlers) =>
    handlers
      .handle("list", () =>
        toApiCrudEffect(
          Effect.gen(function* () {
            yield* assertAccessAny("appleCredential", "read");
            const ctx = yield* CurrentActor;
            const repo = yield* ApplePushCertificateRepo;
            const items = yield* repo.listByOrg({ organizationId: ctx.organizationId });
            const visible = yield* filterByAppleTeamRead(
              items,
              (item) => item.appleTeamId,
              (item) => item.isProtected,
            );
            return { items: visible.map(toApiApplePushCertificate) };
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
            const repo = yield* ApplePushCertificateRepo;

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

            const r2Key = `apple-push-certificates/${ctx.organizationId}/${crypto.randomUUID()}.p12.enc`;
            yield* artifacts.put(r2Key, blob);

            const now = new Date().toISOString();
            yield* storeCredentialRow({
              r2Key,
              write: repo.insert({
                id: payload.id,
                organizationId: ctx.organizationId,
                appleTeamId: team.id,
                bundleIdentifier: payload.bundleIdentifier,
                serialNumber: payload.serialNumber,
                validFrom: payload.validFrom,
                validUntil: payload.validUntil,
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
              action: "apple.push-certificate.upload",
              resourceType: "appleCredential",
              resourceId: payload.id,
              metadata: {
                serialNumber: payload.serialNumber,
                bundleIdentifier: payload.bundleIdentifier,
                appleTeamId: payload.appleTeamIdentifier,
              },
            });

            return toApiApplePushCertificate({
              id: payload.id,
              organizationId: ctx.organizationId,
              appleTeamId: team.id,
              bundleIdentifier: payload.bundleIdentifier,
              serialNumber: payload.serialNumber,
              validFrom: payload.validFrom,
              validUntil: payload.validUntil,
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
            const repo = yield* ApplePushCertificateRepo;
            const existing = yield* repo.findById({ id: params.id });
            yield* assertOrgOwnership(existing.organizationId, "Push certificate");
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
              action: "apple.push-certificate.delete",
              resourceType: "appleCredential",
              resourceId: params.id,
              metadata: { serialNumber: existing.serialNumber },
            });
            return { deleted: 1 };
          }),
        ),
      )
      .handle("download", ({ params }) =>
        toApiBadRequestReadEffect(
          Effect.gen(function* () {
            const repo = yield* ApplePushCertificateRepo;
            const teams = yield* AppleTeamRepo;
            const artifacts = yield* CredentialArtifacts;

            const existing = yield* repo.findById({ id: params.id });
            yield* assertOrgOwnership(existing.organizationId, "Push certificate");
            const team = yield* teams.findById({ id: existing.appleTeamId });
            yield* assertAppleCredentialAccess({
              action: "download",
              appleTeamRowId: existing.appleTeamId,
              credentialIsProtected: existing.isProtected,
            });

            const blob = yield* artifacts.get(existing.r2Key, "Push certificate");

            yield* logSecretAccess({
              action: "apple.push-certificate.download",
              resourceType: "appleCredential",
              resourceId: params.id,
              metadata: { serialNumber: existing.serialNumber },
            });

            return {
              id: existing.id,
              ciphertext: toBase64(blob),
              wrappedDek: existing.wrappedDek,
              vaultVersion: existing.vaultVersion,
              bundleIdentifier: existing.bundleIdentifier,
              serialNumber: existing.serialNumber,
              appleTeamIdentifier: team.appleTeamId,
              validFrom: existing.validFrom,
              validUntil: existing.validUntil,
            };
          }),
        ),
      )
      .handle("protect", ({ params }) => setProtectionEffect(params.id, true))
      .handle("unprotect", ({ params }) => setProtectionEffect(params.id, false)),
);
