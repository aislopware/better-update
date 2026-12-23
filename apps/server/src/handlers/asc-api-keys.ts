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
import { boundProjectFields, loadBoundProjectFields } from "../auth/bound-projects";
import { CurrentActor } from "../auth/current-actor";
import { assertOrgOwnership } from "../auth/ownership";
import { assertAccessAny, assertOrgAdmin } from "../auth/policy";
import { CredentialArtifacts } from "../cloudflare/credential-artifacts";
import { BadRequest, NotFound } from "../errors";
import { toApiAscApiKey } from "../http/to-api";
import {
  toApiBadRequestReadEffect,
  toApiCrudEffect,
  toApiWriteEffect,
} from "../http/to-api-effect";
import { toDbNull } from "../lib/nullable";
import { AppleTeamRepo } from "../repositories/apple-teams";
import { AscApiKeyRepo } from "../repositories/asc-api-keys";
import { ProjectCredentialBindingRepo } from "../repositories/project-credential-bindings";

const decodeBase64 = (value: string) =>
  Effect.try({
    try: () => fromBase64(value),
    catch: () => new BadRequest({ message: "ASC API key must be valid base64" }),
  });

// The row whose bindings a key answers with: its team's (cascade, spec §1a), or
// its own when it is team-less.
const bindingRefOf = (key: { readonly id: string; readonly appleTeamId: string | null }) =>
  key.appleTeamId === null
    ? { resourceType: "ascApiKey" as const, resourceId: key.id }
    : { resourceType: "appleTeam" as const, resourceId: key.appleTeamId };

// Toggle the per-row protected flag (GITLAB-RBAC-SPEC §3b) — org admin only,
// idempotent, audit-logged. The row flag is the whole gate for this key; the
// team flag only guards team-level interactions. Team-less keys are created
// protected.
const setProtectionEffect = (id: string, isProtected: boolean) =>
  toApiCrudEffect(
    Effect.gen(function* () {
      const repo = yield* AscApiKeyRepo;
      const existing = yield* repo.findById({ id });
      yield* assertOrgOwnership(existing.organizationId, "ASC API key");
      yield* assertOrgAdmin;
      const ctx = yield* CurrentActor;
      yield* repo.setProtection({
        id,
        organizationId: ctx.organizationId,
        isProtected,
        now: new Date().toISOString(),
      });
      yield* logAudit({
        action: isProtected ? "apple.asc-api-key.protect" : "apple.asc-api-key.unprotect",
        resourceType: "appleCredential",
        resourceId: id,
        metadata: { keyId: existing.keyId, name: existing.name },
      });
      const bound = yield* loadBoundProjectFields(bindingRefOf(existing));
      return toApiAscApiKey({ ...existing, isProtected }, bound);
    }),
  );

export const AscApiKeysGroupLive = HttpApiBuilder.group(ManagementApi, "ascApiKeys", (handlers) =>
  handlers
    .handle("list", () =>
      toApiCrudEffect(
        Effect.gen(function* () {
          yield* assertAccessAny("appleCredential", "read");
          const ctx = yield* CurrentActor;
          const repo = yield* AscApiKeyRepo;
          const bindingsRepo = yield* ProjectCredentialBindingRepo;
          const { organizationId } = ctx;
          const [visible, appleTeam, ascApiKey] = yield* Effect.all(
            [
              repo.listByOrg({ organizationId }).pipe(
                Effect.flatMap((items) =>
                  filterByAppleTeamRead(
                    items,
                    (item) => item.appleTeamId,
                    (item) => item.isProtected,
                    { teamlessBindingIdOf: (item) => item.id },
                  ),
                ),
              ),
              bindingsRepo.bindingsByResource({ organizationId, resourceType: "appleTeam" }),
              bindingsRepo.bindingsByResource({ organizationId, resourceType: "ascApiKey" }),
            ],
            { concurrency: "unbounded" },
          );
          const bindings = { appleTeam, ascApiKey };
          return {
            items: visible.map((item) => {
              const { resourceType, resourceId } = bindingRefOf(item);
              return toApiAscApiKey(
                item,
                boundProjectFields(ctx, bindings[resourceType].get(resourceId)),
              );
            }),
          };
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
          const repo = yield* AscApiKeyRepo;

          yield* assertVaultVersionCurrent({
            organizationId: ctx.organizationId,
            vaultVersion: payload.vaultVersion,
          });

          const blob = yield* decodeBase64(payload.ciphertext);

          const team = payload.appleTeamIdentifier
            ? yield* teams.upsertByAppleTeamId({
                organizationId: ctx.organizationId,
                appleTeamId: payload.appleTeamIdentifier,
                appleTeamType: payload.appleTeamType,
                name: toDbNull(payload.appleTeamName),
              })
            : null;
          const teamId = team === null ? null : team.id;

          const r2Key = `asc-api-keys/${ctx.organizationId}/${crypto.randomUUID()}.p8.enc`;
          yield* artifacts.put(r2Key, blob);

          const rolesJson = JSON.stringify(payload.roles ?? []);
          // Team-less keys start protected (spec §3b); team-scoped keys
          // snapshot their team's flag. An org admin can toggle afterwards.
          const isProtected = team === null ? true : team.isProtected;
          const now = new Date().toISOString();
          yield* storeCredentialRow({
            r2Key,
            write: repo.insert({
              id: payload.id,
              organizationId: ctx.organizationId,
              appleTeamId: teamId,
              keyId: payload.keyId,
              issuerId: toDbNull(payload.issuerId),
              name: payload.name,
              roles: rolesJson,
              r2Key,
              wrappedDek: payload.wrappedDek,
              vaultVersion: payload.vaultVersion,
              isProtected,
              createdAt: now,
              updatedAt: now,
            }),
            findStored: repo.findById({ id: payload.id }),
          });

          const bindingRef = bindingRefOf({ id: payload.id, appleTeamId: teamId });
          yield* autoBindCredential({ ...bindingRef, projectId: payload.projectId });

          yield* logAudit({
            action: "apple.asc-api-key.upload",
            resourceType: "appleCredential",
            resourceId: payload.id,
            metadata: { keyId: payload.keyId, name: payload.name },
          });

          return toApiAscApiKey(
            {
              id: payload.id,
              organizationId: ctx.organizationId,
              appleTeamId: teamId,
              keyId: payload.keyId,
              issuerId: toDbNull(payload.issuerId),
              name: payload.name,
              roles: rolesJson,
              r2Key,
              wrappedDek: payload.wrappedDek,
              vaultVersion: payload.vaultVersion,
              isProtected,
              createdAt: now,
              updatedAt: now,
            },
            yield* loadBoundProjectFields(bindingRef),
          );
        }),
      ),
    )
    .handle("delete", ({ params }) =>
      toApiCrudEffect(
        Effect.gen(function* () {
          const repo = yield* AscApiKeyRepo;
          const existing = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(existing.organizationId, "ASC API key");
          yield* assertAppleCredentialAccess({
            action: "delete",
            appleTeamRowId: existing.appleTeamId,
            credentialIsProtected: existing.isProtected,
            ascApiKeyId: existing.id,
          });
          yield* deleteCredential({
            r2Key: existing.r2Key,
            deleteRow: repo.delete({ id: params.id }),
          });
          // Team-less keys bind individually — their rows die with the key.
          const bindings = yield* ProjectCredentialBindingRepo;
          yield* bindings.removeAllForResource({
            organizationId: existing.organizationId,
            resourceType: "ascApiKey",
            resourceId: existing.id,
          });
          yield* logAudit({
            action: "apple.asc-api-key.delete",
            resourceType: "appleCredential",
            resourceId: params.id,
            metadata: { keyId: existing.keyId, name: existing.name },
          });
          return { deleted: 1 };
        }),
      ),
    )
    .handle("getCredentials", ({ params }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          const teams = yield* AppleTeamRepo;
          const repo = yield* AscApiKeyRepo;
          const artifacts = yield* CredentialArtifacts;

          const key = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(key.organizationId, "ASC API key");

          const teamIdentifier =
            key.appleTeamId === null
              ? null
              : (yield* teams
                  .findById({ id: key.appleTeamId })
                  .pipe(Effect.mapError(() => new NotFound({ message: "Apple team not found" }))))
                  .appleTeamId;
          yield* assertAppleCredentialAccess({
            action: "download",
            appleTeamRowId: key.appleTeamId,
            credentialIsProtected: key.isProtected,
            ascApiKeyId: key.id,
          });

          const blob = yield* artifacts.get(key.r2Key, "ASC API key");

          yield* logSecretAccess({
            action: "apple.asc-api-key.download-credentials",
            resourceType: "appleCredential",
            resourceId: key.id,
            metadata: { keyId: key.keyId, hasAppleTeam: key.appleTeamId !== null },
          });

          return {
            ascApiKeyId: key.id,
            ciphertext: toBase64(blob),
            wrappedDek: key.wrappedDek,
            vaultVersion: key.vaultVersion,
            keyId: key.keyId,
            issuerId: key.issuerId,
            appleTeamIdentifier: teamIdentifier,
          };
        }),
      ),
    )
    .handle("protect", ({ params }) => setProtectionEffect(params.id, true))
    .handle("unprotect", ({ params }) => setProtectionEffect(params.id, false)),
);
