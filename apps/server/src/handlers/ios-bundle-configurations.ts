import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { assertIosCredentialRefs } from "../application/validate-credential-refs";
import { logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";
import { assertOrgOwnership, assertProjectOwnership } from "../auth/ownership";
import { assertAccess } from "../auth/policy";
import { toApiIosBundleConfiguration } from "../http/to-api";
import { toApiCrudEffect, toApiWriteEffect } from "../http/to-api-effect";
import { toDbNull } from "../lib/nullable";
import { IosBundleConfigurationRepo } from "../repositories/ios-bundle-configurations";

export const IosBundleConfigurationsGroupLive = HttpApiBuilder.group(
  ManagementApi,
  "iosBundleConfigurations",
  (handlers) =>
    handlers
      .handle("list", ({ params }) =>
        toApiCrudEffect(
          Effect.gen(function* () {
            yield* assertProjectOwnership(params.projectId);
            yield* assertAccess("iosBundleConfiguration", "read", {
              kind: "project",
              projectId: params.projectId,
            });
            const repo = yield* IosBundleConfigurationRepo;
            const items = yield* repo.listByProject({ projectId: params.projectId });
            return { items: items.map(toApiIosBundleConfiguration) };
          }),
        ),
      )
      .handle("create", ({ params, payload }) =>
        toApiWriteEffect(
          Effect.gen(function* () {
            yield* assertProjectOwnership(params.projectId);
            yield* assertAccess("iosBundleConfiguration", "create", {
              kind: "project",
              projectId: params.projectId,
            });
            const ctx = yield* CurrentActor;
            const repo = yield* IosBundleConfigurationRepo;

            // Referenced credentials must exist in this org (fail-fast; the
            // resolve endpoint re-checks at build time).
            yield* assertIosCredentialRefs(payload);

            const id = crypto.randomUUID();
            const now = new Date().toISOString();
            const model = {
              id,
              organizationId: ctx.organizationId,
              projectId: params.projectId,
              bundleIdentifier: payload.bundleIdentifier,
              distributionType: payload.distributionType,
              appleTeamId: payload.appleTeamId,
              appleDistributionCertificateId: toDbNull(payload.appleDistributionCertificateId),
              appleProvisioningProfileId: toDbNull(payload.appleProvisioningProfileId),
              applePushKeyId: toDbNull(payload.applePushKeyId),
              ascApiKeyId: toDbNull(payload.ascApiKeyId),
              targetName: toDbNull(payload.targetName),
              parentBundleIdentifier: toDbNull(payload.parentBundleIdentifier),
              createdAt: now,
              updatedAt: now,
            };

            yield* repo.insert(model);
            yield* logAudit({
              action: "ios.bundle-configuration.create",
              resourceType: "iosBundleConfiguration",
              resourceId: id,
              projectId: params.projectId,
              metadata: {
                bundleIdentifier: payload.bundleIdentifier,
                distributionType: payload.distributionType,
                ...compact({
                  targetName: payload.targetName,
                  parentBundleIdentifier: payload.parentBundleIdentifier,
                }),
              },
            });
            return toApiIosBundleConfiguration(model);
          }),
        ),
      )
      // A write, not a plain CRUD update: rebinding can fail validation
      // (assertIosCredentialRefs rejects a macOS certificate) as well as authz.
      .handle("update", ({ params, payload }) =>
        toApiWriteEffect(
          Effect.gen(function* () {
            const repo = yield* IosBundleConfigurationRepo;
            const existing = yield* repo.findById({ id: params.id });
            yield* assertOrgOwnership(existing.organizationId, "iOS bundle configuration");
            yield* assertAccess("iosBundleConfiguration", "update", {
              kind: "project",
              projectId: existing.projectId,
            });
            yield* assertIosCredentialRefs(payload);

            const now = new Date().toISOString();
            yield* repo.update({
              id: params.id,
              appleDistributionCertificateId: payload.appleDistributionCertificateId,
              appleProvisioningProfileId: payload.appleProvisioningProfileId,
              applePushKeyId: payload.applePushKeyId,
              ascApiKeyId: payload.ascApiKeyId,
              targetName: payload.targetName,
              parentBundleIdentifier: payload.parentBundleIdentifier,
              updatedAt: now,
            });
            yield* logAudit({
              action: "ios.bundle-configuration.update",
              resourceType: "iosBundleConfiguration",
              resourceId: params.id,
              projectId: existing.projectId,
              metadata: {
                bundleIdentifier: existing.bundleIdentifier,
                distributionType: existing.distributionType,
              },
            });
            const merged = yield* repo.findById({ id: params.id });
            return toApiIosBundleConfiguration(merged);
          }),
        ),
      )
      .handle("delete", ({ params }) =>
        toApiCrudEffect(
          Effect.gen(function* () {
            const repo = yield* IosBundleConfigurationRepo;
            const existing = yield* repo.findById({ id: params.id });
            yield* assertOrgOwnership(existing.organizationId, "iOS bundle configuration");
            yield* assertAccess("iosBundleConfiguration", "delete", {
              kind: "project",
              projectId: existing.projectId,
            });
            yield* repo.delete({ id: params.id });
            yield* logAudit({
              action: "ios.bundle-configuration.delete",
              resourceType: "iosBundleConfiguration",
              resourceId: params.id,
              projectId: existing.projectId,
              metadata: {
                bundleIdentifier: existing.bundleIdentifier,
                distributionType: existing.distributionType,
              },
            });
            return { deleted: 1 };
          }),
        ),
      ),
);
