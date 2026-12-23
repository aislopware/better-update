import { fromBase64, toBase64 } from "@better-update/encoding";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { assertBindableProject, autoBindCredential } from "../application/auto-bind-credential";
import {
  deleteCredential,
  discardFile,
  storeCredentialRow,
} from "../application/credential-objects";
import { assertDistributionCertificateRef } from "../application/validate-credential-refs";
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
import { parseProvisioningProfile } from "../domain/apple-provisioning-profile-parser";
import { BadRequest } from "../errors";
import { toApiAppleProvisioningProfile } from "../http/to-api";
import {
  toApiBadRequestReadEffect,
  toApiCrudEffect,
  toApiWriteEffect,
} from "../http/to-api-effect";
import { toDbNull } from "../lib/nullable";
import { AppleProvisioningProfileRepo } from "../repositories/apple-provisioning-profiles";
import { AppleTeamRepo } from "../repositories/apple-teams";

import type { InvalidProvisioningProfile } from "../domain/apple-provisioning-profile-parser";

const mapInvalid = (error: InvalidProvisioningProfile) =>
  new BadRequest({ message: error.message });

const decodeBase64 = (value: string) =>
  Effect.try({
    try: () => fromBase64(value),
    catch: () => new BadRequest({ message: "Provisioning profile must be valid base64" }),
  });

// Toggle the per-row protected flag (GITLAB-RBAC-SPEC §3b) — org admin only,
// idempotent, audit-logged. The row flag is the whole gate for this
// credential; the team flag only guards team-level interactions.
const setProtectionEffect = (id: string, isProtected: boolean) =>
  toApiCrudEffect(
    Effect.gen(function* () {
      const repo = yield* AppleProvisioningProfileRepo;
      const existing = yield* repo.findById({ id });
      yield* assertOrgOwnership(existing.organizationId, "Provisioning profile");
      yield* assertOrgAdmin;
      const ctx = yield* CurrentActor;
      yield* repo.setProtection({
        id,
        organizationId: ctx.organizationId,
        isProtected,
        now: new Date().toISOString(),
      });
      yield* logAudit({
        action: isProtected
          ? "apple.provisioning-profile.protect"
          : "apple.provisioning-profile.unprotect",
        resourceType: "appleCredential",
        resourceId: id,
        metadata: {
          bundleIdentifier: existing.bundleIdentifier,
          distributionType: existing.distributionType,
        },
      });
      return toApiAppleProvisioningProfile({ ...existing, isProtected });
    }),
  );

export const AppleProvisioningProfilesGroupLive = HttpApiBuilder.group(
  ManagementApi,
  "appleProvisioningProfiles",
  (handlers) =>
    handlers
      .handle("list", ({ query }) =>
        toApiCrudEffect(
          Effect.gen(function* () {
            yield* assertAccessAny("appleCredential", "read");
            const ctx = yield* CurrentActor;
            const repo = yield* AppleProvisioningProfileRepo;
            const items = yield* repo.list({
              organizationId: ctx.organizationId,
              bundleIdentifier: query.bundleIdentifier,
              distributionType: query.distributionType,
              appleTeamId: query.appleTeamId,
            });
            const visible = yield* filterByAppleTeamRead(
              items,
              (item) => item.appleTeamId,
              (item) => item.isProtected,
            );
            return { items: visible.map(toApiAppleProvisioningProfile) };
          }),
        ),
      )
      .handle("upload", ({ payload }) =>
        toApiWriteEffect(
          Effect.gen(function* () {
            const ctx = yield* CurrentActor;
            const artifacts = yield* CredentialArtifacts;
            const teams = yield* AppleTeamRepo;
            const repo = yield* AppleProvisioningProfileRepo;

            const bytes = yield* decodeBase64(payload.profileBase64);
            const parsed = yield* parseProvisioningProfile(bytes).pipe(Effect.mapError(mapInvalid));
            yield* assertAppleCredentialCreate({
              appleTeamIdentifier: parsed.appleTeamId,
              projectId: payload.projectId,
            });
            yield* assertBindableProject(payload.projectId);
            yield* assertDistributionCertificateRef(payload.appleDistributionCertificateId);

            const team = yield* teams.upsertByAppleTeamId({
              organizationId: ctx.organizationId,
              appleTeamId: parsed.appleTeamId,
              name: parsed.teamName,
            });

            // The create gate reads the team's flag only. An upload that replaces a
            // stored profile must also pass that profile's own flag.
            const profileKey = {
              organizationId: ctx.organizationId,
              appleTeamId: team.id,
              bundleIdentifier: parsed.bundleIdentifier,
              distributionType: parsed.distributionType,
            };
            const replaced = yield* repo.findByKey(profileKey);
            if (replaced !== null) {
              yield* assertAppleCredentialAccess({
                action: "update",
                appleTeamRowId: team.id,
                credentialIsProtected: replaced.isProtected,
              });
            }

            yield* autoBindCredential({
              resourceType: "appleTeam",
              resourceId: team.id,
              projectId: payload.projectId,
            });

            const id = crypto.randomUUID();
            const r2Key = `apple-provisioning-profiles/${ctx.organizationId}/${id}.mobileprovision`;
            yield* artifacts.put(r2Key, bytes);

            const { model: profile, previousR2Key } = yield* storeCredentialRow({
              r2Key,
              replacedR2Key: replaced?.r2Key,
              write: repo.upsert({
                id,
                organizationId: ctx.organizationId,
                appleTeamId: team.id,
                appleDistributionCertificateId: toDbNull(payload.appleDistributionCertificateId),
                bundleIdentifier: parsed.bundleIdentifier,
                distributionType: parsed.distributionType,
                developerPortalIdentifier: parsed.developerPortalIdentifier,
                profileName: parsed.profileName,
                validUntil: parsed.validUntil,
                r2Key,
                isManaged: payload.isManaged ?? false,
                deviceRosterHash: toDbNull(payload.deviceRosterHash),
                isProtected: team.isProtected,
              }),
              findStored: repo.findByKey(profileKey),
            });

            if (previousR2Key !== null) {
              yield* discardFile(previousR2Key);
            }

            yield* logAudit({
              action: "apple.provisioning-profile.upload",
              resourceType: "appleCredential",
              resourceId: profile.id,
              metadata: {
                bundleIdentifier: parsed.bundleIdentifier,
                distributionType: parsed.distributionType,
                appleTeamId: parsed.appleTeamId,
                isManaged: payload.isManaged ?? false,
              },
            });

            return toApiAppleProvisioningProfile(profile);
          }),
        ),
      )
      .handle("delete", ({ params }) =>
        toApiCrudEffect(
          Effect.gen(function* () {
            const repo = yield* AppleProvisioningProfileRepo;
            const existing = yield* repo.findById({ id: params.id });
            yield* assertOrgOwnership(existing.organizationId, "Provisioning profile");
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
              action: "apple.provisioning-profile.delete",
              resourceType: "appleCredential",
              resourceId: params.id,
              metadata: {
                bundleIdentifier: existing.bundleIdentifier,
                distributionType: existing.distributionType,
              },
            });
            return { deleted: 1 };
          }),
        ),
      )
      .handle("download", ({ params }) =>
        toApiBadRequestReadEffect(
          Effect.gen(function* () {
            const repo = yield* AppleProvisioningProfileRepo;
            const artifacts = yield* CredentialArtifacts;

            const existing = yield* repo.findById({ id: params.id });
            yield* assertOrgOwnership(existing.organizationId, "Provisioning profile");
            yield* assertAppleCredentialAccess({
              action: "download",
              appleTeamRowId: existing.appleTeamId,
              credentialIsProtected: existing.isProtected,
            });

            const profileBytes = yield* artifacts.get(existing.r2Key, "Provisioning profile");

            yield* logSecretAccess({
              action: "apple.provisioning-profile.download",
              resourceType: "appleCredential",
              resourceId: params.id,
              metadata: {
                bundleIdentifier: existing.bundleIdentifier,
                distributionType: existing.distributionType,
              },
            });

            return {
              id: existing.id,
              profileBase64: toBase64(profileBytes),
              bundleIdentifier: existing.bundleIdentifier,
              distributionType: existing.distributionType,
              profileName: existing.profileName,
              developerPortalIdentifier: existing.developerPortalIdentifier,
            };
          }),
        ),
      )
      .handle("protect", ({ params }) => setProtectionEffect(params.id, true))
      .handle("unprotect", ({ params }) => setProtectionEffect(params.id, false)),
);
